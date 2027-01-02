/**
 * Typed AST definitions for the BaroCAD declarative CAD DSL.
 *
 * All parser outputs are immutable data trees carrying exact 1-based `(line, col)`
 * spans so compiler passes, validators, and IDE diagnostics never need to re-parse
 * raw lines with ad-hoc regular expressions.
 */
import type { Token } from './lexer.js';

export interface Span {
  readonly line: number;
  readonly col: number;
}

export type ValueExpr =
  | { readonly kind: 'number'; readonly value: number; readonly raw: string; readonly line: number; readonly col: number }
  | { readonly kind: 'string'; readonly value: string; readonly line: number; readonly col: number }
  | { readonly kind: 'bool'; readonly value: boolean; readonly line: number; readonly col: number }
  | { readonly kind: 'ident'; readonly name: string; readonly line: number; readonly col: number }
  | { readonly kind: 'member'; readonly object: ValueExpr; readonly property: string; readonly line: number; readonly col: number }
  | { readonly kind: 'array'; readonly items: readonly ValueExpr[]; readonly line: number; readonly col: number }
  | { readonly kind: 'record'; readonly entries: readonly RecordEntry[]; readonly line: number; readonly col: number }
  | { readonly kind: 'call'; readonly callee: string; readonly args: readonly ValueExpr[]; readonly line: number; readonly col: number }
  | { readonly kind: 'range'; readonly min: ValueExpr; readonly max: ValueExpr; readonly bracketed?: boolean; readonly line: number; readonly col: number }
  | { readonly kind: 'expr'; readonly raw: string; readonly tokens: readonly Token[]; readonly line: number; readonly col: number };

export interface RecordEntry {
  readonly key: string;
  readonly value: ValueExpr;
  readonly line: number;
  readonly col: number;
}

export type StatementArg =
  | { readonly kind: 'positional'; readonly value: ValueExpr; readonly commaBefore?: boolean }
  | { readonly kind: 'kv'; readonly key: string; readonly value: ValueExpr; readonly line: number; readonly col: number; readonly commaBefore?: boolean };

export interface Statement {
  readonly command: string;
  readonly line: number;
  readonly col: number;
  readonly indent: number;
  readonly args: readonly StatementArg[];
  readonly positional: readonly ValueExpr[];
  readonly kv: Readonly<Record<string, ValueExpr>>;
  readonly rawLine: string;
  readonly hasBlockColon: boolean;
  readonly hasTopLevelComma?: boolean;
  readonly body?: readonly Statement[];
  /** Populated only by `parseWithRecovery` when a statement line failed strict lex/parse. */
  readonly parseError?: string;
}

export interface Program {
  readonly statements: readonly Statement[];
}

export class ParseError extends Error {
  readonly line: number;
  readonly col: number;
  constructor(message: string, line: number, col: number) {
    super(`Line ${line}, Col ${col}: ${message}`);
    this.name = 'ParseError';
    this.line = line;
    this.col = col;
  }
}
