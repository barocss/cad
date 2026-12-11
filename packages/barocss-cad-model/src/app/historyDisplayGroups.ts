import { featureId } from '../doc/ids';
import { featureLabel } from '../doc/labels';
import type { StudioDoc } from '../doc/types';

/**
 * Session-only named display group for contiguous modeling history steps (#764).
 * Owns membership strictly by stable feature ID (`featureId(doc.nodes, index)`),
 * never by array index, and never mutates document nodes, geometry, or Undo history.
 */
export interface HistoryDisplayGroup {
  readonly id: string;
  readonly name: string;
  readonly featureIds: readonly string[];
  readonly collapsed: boolean;
}

export interface HistoryDisplayGroupItem {
  readonly kind: 'group';
  readonly group: HistoryDisplayGroup;
  readonly memberIndices: readonly number[];
  readonly memberFeatureIds: readonly string[];
  readonly issueIndices: readonly number[];
  readonly suppressedCount: number;
  readonly heldCount: number;
  readonly rolledCount: number;
  readonly detachedCount: number;
}

export interface HistoryDisplayStepItem {
  readonly kind: 'step';
  readonly index: number;
  readonly featureId: string;
}

export type HistoryDisplayItem = HistoryDisplayGroupItem | HistoryDisplayStepItem;

export interface HistoryIssueTarget {
  readonly index: number;
  readonly featureId: string;
  readonly label: string;
  readonly groupId: string | null;
  readonly groupName: string | null;
  readonly reason: 'failed' | 'held' | 'suppressed';
}

export interface ProjectedHistoryDisplay {
  readonly items: readonly HistoryDisplayItem[];
  readonly activeGroupCount: number;
  readonly totalGroupedSteps: number;
  readonly issueTargets: readonly HistoryIssueTarget[];
}

export type HistoryGroupMutationResult =
  | { readonly ok: true; readonly groups: readonly HistoryDisplayGroup[]; readonly group: HistoryDisplayGroup }
  | { readonly ok: false; readonly reason: string };

export interface CreateHistoryDisplayGroupInput {
  readonly name: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly id?: string;
}

const ERR_GROUP_NAME_EMPTY: HistoryGroupMutationResult = { ok: false, reason: 'Group name cannot be empty.' };
const ERR_GROUP_STEPS_NOT_VISIBLE: HistoryGroupMutationResult = {
  ok: false,
  reason: 'Selected start and end steps must be visible history features.',
};
const ERR_GROUP_EMPTY_SELECTION: HistoryGroupMutationResult = {
  ok: false,
  reason: 'Select at least one history feature to group.',
};

/**
 * Creates a named display group from a contiguous slice of `visibleNodeIndices`.
 * Refuses empty names, out-of-range indices, or overlap with any existing group (no nesting/overlap).
 */
export function createHistoryDisplayGroup(
  doc: StudioDoc,
  visibleNodeIndices: readonly number[],
  groups: readonly HistoryDisplayGroup[],
  input: CreateHistoryDisplayGroupInput,
): HistoryGroupMutationResult {
  const name = input.name.trim();
  if (!name) return ERR_GROUP_NAME_EMPTY;

  const startPos = visibleNodeIndices.indexOf(input.startIndex);
  const endPos = visibleNodeIndices.indexOf(input.endIndex);
  if (startPos < 0 || endPos < 0) {
    return ERR_GROUP_STEPS_NOT_VISIBLE;
  }

  const lo = Math.min(startPos, endPos);
  const hi = Math.max(startPos, endPos);
  const sliceIndices = visibleNodeIndices.slice(lo, hi + 1);
  if (sliceIndices.length === 0) {
    return ERR_GROUP_EMPTY_SELECTION;
  }

  const sliceFeatureIds = sliceIndices.map(idx => featureId(doc.nodes, idx));
  const usedIds = new Set<string>();
  for (const g of groups) {
    for (const fid of g.featureIds) usedIds.add(fid);
  }
  const overlapping = sliceFeatureIds.find(fid => usedIds.has(fid));
  if (overlapping) {
    return {
      ok: false,
      reason: `Feature "${overlapping}" already belongs to another display group (nested/overlapping groups are not allowed).`,
    };
  }

  const group: HistoryDisplayGroup = {
    id: input.id ?? `hgrp_${Date.now().toString(36)}_${groups.length + 1}`,
    name,
    featureIds: sliceFeatureIds,
    collapsed: false,
  };
  return { ok: true, groups: [...groups, group], group };
}

/** Pure rename of an existing display group. */
export function renameHistoryDisplayGroup(
  groups: readonly HistoryDisplayGroup[],
  groupId: string,
  nextName: string,
): HistoryGroupMutationResult {
  const trimmed = nextName.trim();
  if (!trimmed) return ERR_GROUP_NAME_EMPTY;
  const idx = groups.findIndex(g => g.id === groupId);
  if (idx < 0) return { ok: false, reason: `Display group "${groupId}" not found.` };
  const updated: HistoryDisplayGroup = { ...groups[idx], name: trimmed };
  const next = groups.map((g, i) => (i === idx ? updated : g));
  return { ok: true, groups: next, group: updated };
}

/** Toggles or sets the collapsed state of a display group without mutating document state. */
export function toggleHistoryDisplayGroupCollapsed(
  groups: readonly HistoryDisplayGroup[],
  groupId: string,
  collapsed?: boolean,
): readonly HistoryDisplayGroup[] {
  return groups.map(g => (g.id === groupId ? { ...g, collapsed: collapsed ?? !g.collapsed } : g));
}

/** Removes a display group while leaving every feature untouched in the document. */
export function ungroupHistoryDisplayGroup(
  groups: readonly HistoryDisplayGroup[],
  groupId: string,
): readonly HistoryDisplayGroup[] {
  return groups.filter(g => g.id !== groupId);
}

/**
 * Reconciles session display groups against current visible history steps using stable feature IDs.
 * - Deleted features drop out cleanly.
 * - If a reorder makes a group non-contiguous, keeps the longest contiguous run inside the group
 *   and renders moved-away members as ordinary ungrouped steps so no split/overlapping group occurs.
 * - When Undo restores the original feature order, the original stable feature IDs rejoin cleanly.
 */
export function projectHistoryDisplayItems(
  doc: StudioDoc,
  visibleNodeIndices: readonly number[],
  groups: readonly HistoryDisplayGroup[],
  options: {
    readonly marker?: number | null;
    readonly failedFeatureId?: string | null;
    readonly query?: string;
  } = {},
): ProjectedHistoryDisplay {
  const markerAt = options.marker ?? doc.nodes.length;
  const failedFeatureId = options.failedFeatureId ?? null;
  const query = (options.query ?? '').trim().toLowerCase();

  const visibleIds = visibleNodeIndices.map(idx => featureId(doc.nodes, idx));
  const idToVisiblePos = new Map<string, number>();
  for (let pos = 0; pos < visibleIds.length; pos++) {
    idToVisiblePos.set(visibleIds[pos], pos);
  }

  // For each group, compute its surviving contiguous run of visible positions.
  interface ResolvedGroupSpan {
    readonly group: HistoryDisplayGroup;
    readonly startPos: number;
    readonly endPos: number; // inclusive
    readonly detachedCount: number;
  }

  const claimedPos = new Set<number>();
  const spanByStartPos = new Map<number, ResolvedGroupSpan>();

  for (const group of groups) {
    const presentPositions = group.featureIds
      .map(fid => idToVisiblePos.get(fid))
      .filter((p): p is number => p !== undefined && !claimedPos.has(p))
      .sort((a, b) => a - b);

    if (presentPositions.length === 0) continue;

    // Find the longest contiguous run of visible positions (tie-break by earliest run).
    let bestStart = presentPositions[0];
    let bestEnd = presentPositions[0];
    let runStart = presentPositions[0];
    let runEnd = presentPositions[0];

    for (let k = 1; k < presentPositions.length; k++) {
      const p = presentPositions[k];
      if (p === runEnd + 1) {
        runEnd = p;
      } else {
        if (runEnd - runStart > bestEnd - bestStart) {
          bestStart = runStart;
          bestEnd = runEnd;
        }
        runStart = p;
        runEnd = p;
      }
    }
    if (runEnd - runStart > bestEnd - bestStart) {
      bestStart = runStart;
      bestEnd = runEnd;
    }

    const runLen = bestEnd - bestStart + 1;
    const detachedCount = presentPositions.length - runLen;
    for (let p = bestStart; p <= bestEnd; p++) claimedPos.add(p);
    spanByStartPos.set(bestStart, { group, startPos: bestStart, endPos: bestEnd, detachedCount });
  }

  const items: HistoryDisplayItem[] = [];
  const issueTargets: HistoryIssueTarget[] = [];
  let activeGroupCount = 0;
  let totalGroupedSteps = 0;

  const inspectIssue = (nodeIdx: number, fid: string): 'failed' | 'held' | 'suppressed' | null => {
    const node = doc.nodes[nodeIdx];
    if (!node) return null;
    if (failedFeatureId && fid === failedFeatureId) return 'failed';
    if (node.held) return 'held';
    if (node.suppressed) return 'suppressed';
    return null;
  };

  let pos = 0;
  while (pos < visibleNodeIndices.length) {
    const span = spanByStartPos.get(pos);
    if (span) {
      const memberIndices: number[] = [];
      const memberFeatureIds: string[] = [];
      const issueIndices: number[] = [];
      let suppressedCount = 0;
      let heldCount = 0;
      let rolledCount = 0;

      for (let p = span.startPos; p <= span.endPos; p++) {
        const nodeIdx = visibleNodeIndices[p];
        const fid = visibleIds[p];
        const node = doc.nodes[nodeIdx];
        memberIndices.push(nodeIdx);
        memberFeatureIds.push(fid);
        if (nodeIdx >= markerAt) rolledCount++;
        if (node?.suppressed) suppressedCount++;
        if (node?.held) heldCount++;
        const reason = inspectIssue(nodeIdx, fid);
        if (reason) {
          issueIndices.push(nodeIdx);
          issueTargets.push({
            index: nodeIdx,
            featureId: fid,
            label: featureLabel(node, nodeIdx, doc.nodes),
            groupId: span.group.id,
            groupName: span.group.name,
            reason,
          });
        }
      }

      const groupMatchesQuery = !query
        || span.group.name.toLowerCase().includes(query)
        || memberIndices.some((nodeIdx, k) => {
          const label = featureLabel(doc.nodes[nodeIdx], nodeIdx, doc.nodes).toLowerCase();
          return label.includes(query) || memberFeatureIds[k].toLowerCase().includes(query);
        });

      if (groupMatchesQuery) {
        activeGroupCount++;
        totalGroupedSteps += memberIndices.length;
        items.push({
          kind: 'group',
          group: span.group,
          memberIndices,
          memberFeatureIds,
          issueIndices,
          suppressedCount,
          heldCount,
          rolledCount,
          detachedCount: span.detachedCount,
        });
      }

      pos = span.endPos + 1;
      continue;
    }

    const nodeIdx = visibleNodeIndices[pos];
    const fid = visibleIds[pos];
    const node = doc.nodes[nodeIdx];
    const reason = inspectIssue(nodeIdx, fid);
    if (reason && node) {
      issueTargets.push({
        index: nodeIdx,
        featureId: fid,
        label: featureLabel(node, nodeIdx, doc.nodes),
        groupId: null,
        groupName: null,
        reason,
      });
    }

    const stepMatchesQuery = !query
      || featureLabel(node, nodeIdx, doc.nodes).toLowerCase().includes(query)
      || fid.toLowerCase().includes(query);

    if (stepMatchesQuery) {
      items.push({ kind: 'step', index: nodeIdx, featureId: fid });
    }
    pos++;
  }

  return {
    items,
    activeGroupCount,
    totalGroupedSteps,
    issueTargets,
  };
}

/**
 * Expands the display group containing `targetNodeIndex` (if currently collapsed)
 * so jumping directly to a failed/held/suppressed step reveals its chip immediately.
 */
export function expandGroupForNode(
  doc: StudioDoc,
  groups: readonly HistoryDisplayGroup[],
  targetNodeIndex: number,
): readonly HistoryDisplayGroup[] {
  if (targetNodeIndex < 0 || targetNodeIndex >= doc.nodes.length) return groups;
  const fid = featureId(doc.nodes, targetNodeIndex);
  let changed = false;
  const next = groups.map(g => {
    if (g.collapsed && g.featureIds.includes(fid)) {
      changed = true;
      return { ...g, collapsed: false };
    }
    return g;
  });
  return changed ? next : groups;
}

/** Builds the ordered list of keyboard-focusable target keys (`group:<id>` or `step:<index>`) for ArrowLeft/ArrowRight navigation. */
export function buildHistoryFocusOrder(items: readonly HistoryDisplayItem[]): readonly string[] {
  const keys: string[] = [];
  for (const item of items) {
    if (item.kind === 'group') {
      keys.push(`group:${item.group.id}`);
      if (!item.group.collapsed) {
        for (const idx of item.memberIndices) {
          keys.push(`step:${idx}`);
        }
      }
    } else {
      keys.push(`step:${item.index}`);
    }
  }
  return keys;
}

/** Computes the next focusable key along the visible history bar when pressing ArrowLeft (-1) or ArrowRight (+1). */
export function stepHistoryKeyboardFocus(
  items: readonly HistoryDisplayItem[],
  currentKey: string | null,
  direction: -1 | 1,
): string | null {
  const order = buildHistoryFocusOrder(items);
  if (order.length === 0) return null;
  if (!currentKey) return direction > 0 ? order[0] : order[order.length - 1];
  const pos = order.indexOf(currentKey);
  if (pos < 0) return direction > 0 ? order[0] : order[order.length - 1];
  const nextPos = Math.min(order.length - 1, Math.max(0, pos + direction));
  return order[nextPos];
}
