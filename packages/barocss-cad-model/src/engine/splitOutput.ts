import type { ModelNode } from '../doc/types';
import { splitOutputNodesProblem } from '../doc/splitOutput';
import { refusal } from './refusal';
export { splitOutputNodesProblem } from '../doc/splitOutput';
export type SplitOutputSide = 'negative' | 'positive';
export function splitOutputSide(value: unknown): SplitOutputSide | undefined {
  if (value === undefined || value === 'both') return undefined;
  if (value === 'negative' || value === 'positive') return value;
  throw refusal('VALUE', 'Split output side must be Both, Negative or Positive.');
}
export function splitOutputDocumentProblem(input: unknown): string | null {
  const pending: unknown[] = [input], seen = new Set<object>();
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    const doc = value as Record<string, unknown>;
    if (Array.isArray(doc.nodes)) { const problem = splitOutputNodesProblem(doc.nodes); if (problem) return problem; }
    if (Array.isArray(doc.instances)) for (const part of doc.instances) if (part && typeof part === 'object') pending.push(part.doc);
    if (doc.pendingParts && typeof doc.pendingParts === 'object') for (const part of Object.values(doc.pendingParts)) if (part && typeof part === 'object' && 'doc' in part) pending.push(part.doc);
  }
  return null;
}
export function setSplitOutputSide(nodes: readonly ModelNode[], index: number, value: unknown): ModelNode[] {
  const side = splitOutputSide(value), node = nodes[index];
  if (node?.kind !== 'split') return [...nodes];
  if (side === node.outputSide) return [...nodes];
  if (index !== nodes.length - 1) throw refusal('BAD_REFERENCE', 'Split output side can only change on the last History feature. Keep existing downstream references unchanged.');
  const next = { ...node }; if (side) next.outputSide = side; else delete next.outputSide;
  return nodes.map((n, i) => i === index ? next : n);
}
