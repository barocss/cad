// Pure per-invocation parameter resolution context and immutable tree helpers for editFields.
import type { EditField, Nodes } from '../doc/editFieldTypes';
import { dimParameterNames, resolveDim, type Dim, type ModelNode, type StudioDoc } from '../doc/types';
import type { BearingAssemblyContext } from '../engine/bearingContext';
import type { StudioFits } from '../engine/fits';

export type { BindableField, EditField, Nodes } from '../doc/editFieldTypes';

/**
 * Per-invocation dimension reading context. Replaces module-global mutable PARAMS/SEEN state so
 * field reads, writes, and parameter bindings are pure, isolated, and re-entrant.
 */
export interface DimContext {
  readonly params: Readonly<Record<string, number>> | null;
  readonly seen: string[];
  num(v: Dim | undefined): number;
}

export function createDimContext(params: Readonly<Record<string, number>> | null = null): DimContext {
  const seen: string[] = [];
  return {
    params,
    seen,
    num(v: Dim | undefined): number {
      if (typeof v === 'number') return v;
      if (v && params) {
        const resolved = resolveDim(v, params);
        if (resolved !== null) {
          for (const name of dimParameterNames(v)) {
            if (!seen.includes(name)) seen.push(name);
          }
          return resolved;
        }
      }
      return NaN;
    },
  };
}

export const EMPTY_DIM_CONTEXT: DimContext = {
  params: null,
  seen: [],
  num(v: Dim | undefined): number {
    return typeof v === 'number' ? v : NaN;
  },
};

export type RawNumberField = {
  kind: 'number';
  key: string;
  label: string;
  unit?: 'mm' | '°' | '%';
  integerRange?: { min: number; max: number };
  get(nodes: Nodes, ctx?: DimContext): number;
  set(nodes: Nodes, value: number, ctx?: DimContext): ModelNode[];
  param?(nodes: Nodes): string | null;
  bind?(nodes: Nodes, name: string, optionScale?: number): ModelNode[] | null;
};

export type RawEditField = RawNumberField | Exclude<EditField, { kind: 'number' }>;

export interface EditScope {
  readonly originalLoft?: Extract<ModelNode, { kind: 'loft' }>;
  readonly context?: BearingAssemblyContext;
  readonly fits?: StudioFits;
  readonly doc?: Pick<StudioDoc, 'direct'> & Partial<Pick<StudioDoc, 'parameters' | 'drives' | 'frames' | 'fastenerSizes' | 'instances' | 'nodes'>>;
}

export type NumberFieldAdder = (
  key: string,
  label: string,
  unit: 'mm' | '°' | '%' | undefined,
  get: (n: ModelNode, ctx: DimContext) => number,
  set: (n: ModelNode, v: number, ctx: DimContext) => ModelNode,
  integerRange?: { min: number; max: number },
) => void;

export const replace = (nodes: Nodes, i: number, node: ModelNode): ModelNode[] => nodes.map((n, k) => k === i ? node : n);
export const axes = (list: string[]) => list.map(v => ({ value: v, label: v.toUpperCase() }));

export function makeNumberAdder(i: number, out: RawEditField[]): NumberFieldAdder {
  const self = <T extends ModelNode>(n: Nodes) => n[i] as T;
  return (key, label, unit, get, set, integerRange) => {
    out.push({
      kind: 'number',
      key,
      label,
      ...(unit ? { unit } : {}),
      ...(integerRange ? { integerRange } : {}),
      get: (n, ctx = EMPTY_DIM_CONTEXT) => get(self(n), ctx),
      set: (n, v, ctx = EMPTY_DIM_CONTEXT) =>
        integerRange && (!Number.isInteger(v) || v < integerRange.min || v > integerRange.max)
          ? [...n]
          : replace(n, i, set(self(n), v, ctx)),
    });
  };
}

/** The one numeric leaf that changed from `a` to `b` (its path), or null when none or several did. */
export function changedLeaf(a: unknown, b: unknown, path: (string | number)[] = []): (string | number)[] | null | 'many' {
  if (a === b) return null;
  if (typeof b === 'number') return typeof a === 'number' || (a !== null && typeof a === 'object') ? path : 'many';
  if (!b || typeof b !== 'object' || !a || typeof a !== 'object') return 'many';
  let found: (string | number)[] | null = null;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === 'made' && 'kind' in a && 'kind' in b) continue;
    if (k === 'outline' && (a as { kind?: string; profile?: string }).kind === 'sketch' && (b as { kind?: string; profile?: string }).kind === 'sketch'
      && (a as { profile?: string }).profile === 'rectangle' && (b as { profile?: string }).profile === 'rectangle') continue;
    const r = changedLeaf((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], [...path, Array.isArray(b) ? Number(k) : k]);
    if (r === 'many' || (r && found)) return 'many';
    if (r) found = r;
  }
  return found;
}

export const setAt = (root: unknown, path: (string | number)[], value: unknown): unknown => {
  if (!path.length) return value;
  const [k, ...rest] = path, copy = (Array.isArray(root) ? [...root] : { ...(root as object) }) as Record<string | number, unknown>;
  copy[k] = setAt(copy[k], rest, value);
  return copy;
};

export const getAt = (root: unknown, path: (string | number)[]): unknown =>
  path.reduce<unknown>((o, k) => (o as Record<string | number, unknown>)?.[k], root);

export function toPlainEditField(f: RawEditField): EditField {
  if (f.kind !== 'number' || 'bind' in f) return f as EditField;
  return {
    ...f,
    get: (n: Nodes) => f.get(n, EMPTY_DIM_CONTEXT),
    set: (n: Nodes, v: number) => f.set(n, v, EMPTY_DIM_CONTEXT),
  };
}
