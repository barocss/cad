export interface HistoryChipSpan {
  readonly nodeIndex: number;
  readonly left: number;
  readonly right: number;
}

/**
 * Map a horizontal pointer position across visible History bar chips to the
 * corresponding rollback marker (`1..totalNodes - 1`, or `null` for the end).
 */
export function rollbackMarkerFromPointerX(
  chips: readonly HistoryChipSpan[],
  clientX: number,
  totalNodes: number,
): number | null {
  if (!chips.length || totalNodes <= 1) return null;
  const ordered = [...chips].sort((a, b) => a.left - b.left);
  const last = ordered[ordered.length - 1];
  const lastMid = (last.left + last.right) / 2;
  if (clientX >= lastMid) return null;

  let chosen = ordered[0];
  for (const chip of ordered) {
    const mid = (chip.left + chip.right) / 2;
    if (clientX >= mid) chosen = chip;
    else break;
  }
  const next = chosen.nodeIndex + 1;
  return next >= totalNodes ? null : next;
}
