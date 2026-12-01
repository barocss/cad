// Pure EditField and BindableField types shared by sketch/ and app/ without upward cycles.
import type { ModelNode } from './types';

export type Nodes = readonly ModelNode[];

export type EditField =
  | { kind: 'number'; key: string; label: string; unit?: 'mm' | '°' | '%'; integerRange?: { min: number; max: number }; get(nodes: Nodes): number; set(nodes: Nodes, value: number): ModelNode[] }
  | { kind: 'choice'; key: string; label: string; options: { value: string; label: string }[]; get(nodes: Nodes): string; set(nodes: Nodes, value: string): ModelNode[] }
  | { kind: 'toggle'; key: string; label: string; get(nodes: Nodes): boolean; set(nodes: Nodes, value: boolean): ModelNode[] };

/**
 * With the document's parameters, a number field reads parameter references as their values, says
 * which parameter it is bound to, and binds or unbinds one (a field that writes its value to one place,
 * as it is: a diameter stored as a radius cannot take a parameter).
 */
export type BindableField = Extract<EditField, { kind: 'number' }> & {
  param(nodes: Nodes): string | null;
  bind(nodes: Nodes, name: string): ModelNode[] | null;
};
