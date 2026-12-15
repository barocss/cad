// Layer-1 pure validation and reader helpers for DrawingViewState (zero upward imports into drawing/).
import type { DrawingOverlayPosition, DrawingViewState, SheetViewId } from '../doc/drawingTypes';
import { problem, type Problem } from './refusal';
import { isObj as record } from '../util/guards';

const SHEET_VIEW_IDS: readonly SheetViewId[] = ['front', 'top', 'right', 'iso', 'dimetric', 'trimetric'];
const MAX_ID_LEN = 120;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VIEW_STATE_KEYS = new Set([
  'configRowId',
  'assemblyPositionId',
  'explodedViewId',
  'showExplodeTrails',
  'displayStateId',
  'overlayPositions',
]);

function cleanId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ID_LEN || /[\r\n\t]/.test(trimmed) || FORBIDDEN_KEYS.has(trimmed)) return undefined;
  return trimmed;
}

/** Read and sanitize one persisted `DrawingViewState` (returns `null` when empty or invalid). */
export function readDrawingViewState(raw: unknown): DrawingViewState | null {
  if (!record(raw)) return null;
  const configRowId = cleanId(raw.configRowId);
  const assemblyPositionId = cleanId(raw.assemblyPositionId);
  const explodedViewId = cleanId(raw.explodedViewId);
  const showExplodeTrails = typeof raw.showExplodeTrails === 'boolean' ? raw.showExplodeTrails : undefined;
  const displayStateId = cleanId(raw.displayStateId);
  let overlayPositions: DrawingOverlayPosition[] | undefined;
  if (Array.isArray(raw.overlayPositions)) {
    const list: DrawingOverlayPosition[] = [];
    const seen = new Set<string>();
    for (const item of raw.overlayPositions) {
      if (!record(item)) continue;
      const posId = cleanId(item.assemblyPositionId);
      if (!posId || seen.has(posId)) continue;
      if (item.lineStyle !== undefined && item.lineStyle !== 'phantom') continue;
      seen.add(posId);
      list.push({
        assemblyPositionId: posId,
        ...(item.lineStyle === 'phantom' ? { lineStyle: 'phantom' as const } : {}),
      });
    }
    if (list.length) overlayPositions = list;
  }
  const out: DrawingViewState = {
    ...(configRowId ? { configRowId } : {}),
    ...(assemblyPositionId ? { assemblyPositionId } : {}),
    ...(explodedViewId ? { explodedViewId } : {}),
    ...(showExplodeTrails !== undefined ? { showExplodeTrails } : {}),
    ...(displayStateId ? { displayStateId } : {}),
    ...(overlayPositions ? { overlayPositions } : {}),
  };
  return Object.keys(out).length ? out : null;
}

/** Read and sanitize `settings.viewStates` from a saved drawing record. */
export function readDrawingViewStates(raw: unknown): Partial<Record<SheetViewId, DrawingViewState>> | null {
  if (!record(raw)) return null;
  const out: Partial<Record<SheetViewId, DrawingViewState>> = {};
  for (const id of SHEET_VIEW_IDS) {
    const parsed = readDrawingViewState(raw[id]);
    if (parsed) out[id] = parsed;
  }
  return Object.keys(out).length ? out : null;
}

/** Strict structural check on one `DrawingViewState` (for Safe Save & `set_drawing`). */
export function checkDrawingViewStateInput(raw: unknown, where: string): Problem[] {
  const bad = (why: string) => [problem('DRAWING_OPTIONS', `${where}: ${why}`)];
  if (raw === undefined) return [];
  if (!record(raw)) return bad('must be an object.');
  const extra = Object.keys(raw).find(k => !VIEW_STATE_KEYS.has(k));
  if (extra !== undefined) return bad(`unknown field "${extra}".`);
  for (const field of ['configRowId', 'assemblyPositionId', 'explodedViewId', 'displayStateId'] as const) {
    if (raw[field] !== undefined && !cleanId(raw[field])) {
      return bad(`${field} must be a non-empty string up to ${MAX_ID_LEN} characters.`);
    }
  }
  if (raw.showExplodeTrails !== undefined && typeof raw.showExplodeTrails !== 'boolean') {
    return bad('showExplodeTrails must be a boolean.');
  }
  if (raw.overlayPositions !== undefined) {
    if (!Array.isArray(raw.overlayPositions) || raw.overlayPositions.length > 16) {
      return bad('overlayPositions must be an array of at most 16 overlay position entries.');
    }
    const seen = new Set<string>();
    for (let i = 0; i < raw.overlayPositions.length; i++) {
      const entry = raw.overlayPositions[i];
      if (!record(entry)) return bad(`overlayPositions[${i}] must be an object.`);
      const extraEntry = Object.keys(entry).find(k => k !== 'assemblyPositionId' && k !== 'lineStyle');
      if (extraEntry !== undefined) return bad(`overlayPositions[${i}]: unknown field "${extraEntry}".`);
      const posId = cleanId(entry.assemblyPositionId);
      if (!posId) return bad(`overlayPositions[${i}].assemblyPositionId must be a non-empty string.`);
      if (seen.has(posId)) return bad(`overlayPositions[${i}]: duplicate assemblyPositionId "${posId}".`);
      seen.add(posId);
      if (entry.lineStyle !== undefined && entry.lineStyle !== 'phantom') {
        return bad(`overlayPositions[${i}].lineStyle must be "phantom".`);
      }
    }
  }
  return [];
}

/** Strict validation for raw `drawing.viewStates` and `drawing.sheets[].viewState` on save/open. */
export function checkSavedDrawingViewStates(rawDrawing: unknown): Problem[] {
  if (!record(rawDrawing)) return [];
  if (rawDrawing.viewStates !== undefined) {
    if (!record(rawDrawing.viewStates)) {
      return [problem('DRAWING_OPTIONS', 'drawing.viewStates must be an object keyed by view id.')];
    }
    for (const [key, value] of Object.entries(rawDrawing.viewStates)) {
      if (!(SHEET_VIEW_IDS as readonly string[]).includes(key)) {
        return [problem('DRAWING_OPTIONS', `drawing.viewStates: unknown view id "${key}".`)];
      }
      const issues = checkDrawingViewStateInput(value, `drawing.viewStates.${key}`);
      if (issues.length) return issues;
    }
  }
  if (Array.isArray(rawDrawing.sheets)) {
    for (let i = 0; i < rawDrawing.sheets.length; i++) {
      const sh = rawDrawing.sheets[i];
      if (record(sh) && sh.viewState !== undefined) {
        const issues = checkDrawingViewStateInput(sh.viewState, `drawing.sheets[${i}].viewState`);
        if (issues.length) return issues;
      }
    }
  }
  return [];
}
