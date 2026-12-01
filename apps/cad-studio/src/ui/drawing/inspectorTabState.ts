// Pure tab definitions and selection-driven auto-switch state helpers for DrawingInspectorTabs.

export type DrawingInspectorTabId = 'sheet' | 'inspect' | 'checks' | 'export';

export interface DrawingInspectorTabDef {
  id: DrawingInspectorTabId;
  label: string;
}

export const DRAWING_INSPECTOR_TABS: readonly DrawingInspectorTabDef[] = [
  { id: 'sheet', label: 'Sheet' },
  { id: 'inspect', label: 'Inspect' },
  { id: 'checks', label: 'Checks' },
  { id: 'export', label: 'Export' },
] as const;

export interface DrawingSelectionIdentity {
  selectedKind?: string | null;
  selectedId?: string | null;
  selectedTarget?: string | null;
  selectedFrame?: string | null;
}

export function selectionSignature(selection: DrawingSelectionIdentity): string | null {
  if (selection.selectedFrame) return `frame:${selection.selectedFrame}`;
  if (selection.selectedTarget) return `target:${selection.selectedTarget}`;
  if (selection.selectedKind && selection.selectedId) return `${selection.selectedKind}:${selection.selectedId}`;
  return null;
}

export interface InspectorTabState {
  tab: DrawingInspectorTabId;
  lastSelection: string | null;
}

export function createInspectorTabState(initialTab: DrawingInspectorTabId = 'sheet'): InspectorTabState {
  return { tab: initialTab, lastSelection: null };
}

/**
 * Context-driven Inspect auto-switch:
 * - When a new non-null sheet selection arrives (dimension, note, datum target, standalone frame, etc.),
 *   activates the 'inspect' tab automatically.
 * - If the selection has not changed since the last sync, preserves whichever tab the user explicitly picked.
 * - When selection clears, records null while staying on the active tab.
 */
export function syncInspectorTabForSelection(
  state: InspectorTabState,
  selection: DrawingSelectionIdentity,
): InspectorTabState {
  const sig = selectionSignature(selection);
  if (sig === state.lastSelection) return state;
  if (sig !== null) {
    return { tab: 'inspect', lastSelection: sig };
  }
  return { tab: state.tab, lastSelection: null };
}

/**
 * Explicit user tab selection: switches tab while keeping `lastSelection` intact so the
 * current selection does not snap back to Inspect until the user picks a different item.
 */
export function selectInspectorTab(
  state: InspectorTabState,
  tab: DrawingInspectorTabId,
): InspectorTabState {
  if (state.tab === tab) return state;
  return { ...state, tab };
}

/** WAI-ARIA keyboard tab navigation helper. */
export function nextInspectorTabByKey(
  current: DrawingInspectorTabId,
  key: string,
): DrawingInspectorTabId | null {
  const index = DRAWING_INSPECTOR_TABS.findIndex(t => t.id === current);
  if (index < 0) return null;
  if (key === 'ArrowRight') {
    return DRAWING_INSPECTOR_TABS[(index + 1) % DRAWING_INSPECTOR_TABS.length].id;
  }
  if (key === 'ArrowLeft') {
    return DRAWING_INSPECTOR_TABS[(index - 1 + DRAWING_INSPECTOR_TABS.length) % DRAWING_INSPECTOR_TABS.length].id;
  }
  if (key === 'Home') return DRAWING_INSPECTOR_TABS[0].id;
  if (key === 'End') return DRAWING_INSPECTOR_TABS[DRAWING_INSPECTOR_TABS.length - 1].id;
  return null;
}
