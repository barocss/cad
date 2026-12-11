/**
 * Structural validation of split output side exclusions.
 * The kernel still builds both halves; no later feature may recover an excluded half.
 */
export function splitOutputNodesProblem(nodes: readonly unknown[]): string | null {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v);
  const excluded = new Map<number, string>();
  for (const [i, node] of nodes.entries()) if (record(node) && node.kind === 'split' && node.outputSide !== undefined) {
    if (node.outputSide !== 'negative' && node.outputSide !== 'positive') return 'Split: invalid saved output side.';
    excluded.set(i, node.outputSide === 'negative' ? 'positive' : 'negative');
  }
  if (!excluded.size) return null;
  for (const [i, node] of nodes.entries()) {
    const pending: unknown[] = [node], seen = new Set<object>();
    while (pending.length) {
      const value = pending.pop();
      if (!value || typeof value !== 'object' || ArrayBuffer.isView(value) || seen.has(value)) continue;
      seen.add(value);
      if (Array.isArray(value)) {
        for (let k = 0; k < value.length; k++) {
          const item = value[k];
          if (item && typeof item === 'object' && !ArrayBuffer.isView(item)) pending.push(item);
        }
        continue;
      }
      const rec = value as Record<string, unknown>;
      if (rec.kind === 'mesh' || rec.kind === 'point-cloud') continue;
      if (typeof rec.node === 'number' && rec.node < i && excluded.get(rec.node) === rec.side)
        return `Split: feature ${i + 1} references an excluded output side. Restore Both before using that side.`;
      for (const item of Object.values(rec)) {
        if (item && typeof item === 'object' && !ArrayBuffer.isView(item)) pending.push(item);
      }
    }
  }
  return null;
}
