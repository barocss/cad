import type { DrawingSettings, DrawingTable, SheetLayout, SheetViewId, XY } from '@barocss/cad-model/drawing';

export interface PlacedTableBox {
  id: string;
  box: readonly [number, number, number, number];
}

export interface TableHit {
  id: string;
  box: readonly [number, number, number, number];
}

export interface StandardViewHit {
  id: SheetViewId;
  box: readonly [number, number, number, number];
}

const STANDARD_VIEW_ORDER: readonly SheetViewId[] = ['iso', 'dimetric', 'trimetric', 'top', 'front', 'right'];

/** Hit-test a placed drawing table (e.g. BOM table) in sheet mm coordinates. */
export function hitPlacedTable(
  q: XY,
  placed: readonly PlacedTableBox[] | undefined,
  tables: readonly DrawingTable[] | undefined,
): TableHit | null {
  if (!placed?.length || !tables?.length) return null;
  const editable = new Set(tables.map(t => t.id));
  for (const item of placed) {
    if (!editable.has(item.id)) continue;
    const [x0, y0, x1, y1] = item.box;
    if (q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1) {
      return { id: item.id, box: item.box };
    }
  }
  return null;
}

/** Hit-test a visible standard projected view (`TOP`, `FRONT`, `RIGHT`, `ISO`, etc.) in sheet mm coordinates. */
export function hitStandardView(q: XY, layout: SheetLayout): StandardViewHit | null {
  for (const id of STANDARD_VIEW_ORDER) {
    const v = layout.views[id];
    if (!v || v.hidden) continue;
    const [x0, y0, x1, y1] = v.box;
    if (q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1) {
      return { id, box: v.box };
    }
  }
  return null;
}

/** Clamp a table's top-left sheet coordinate inside the drawing frame. */
export function clampTableAt(
  at: XY,
  box: readonly [number, number, number, number],
  frame: readonly [number, number, number, number],
): XY {
  const w = Math.max(1, box[2] - box[0]);
  const h = Math.max(1, box[3] - box[1]);
  const x = Math.max(frame[0] + 2, Math.min(frame[2] - w - 2, at[0]));
  const y = Math.max(frame[1] + 2, Math.min(frame[3] - h - 2, at[1]));
  return [Math.round(x * 10) / 10 || 0, Math.round(y * 10) / 10 || 0];
}

/** Return updated DrawingSettings with a dragged table anchored at `at` (top-left). */
export function commitTableDrag(settings: DrawingSettings, tableId: string, at: XY): DrawingSettings {
  const tables = settings.tables;
  if (!tables?.length) return settings;
  const target = tables.find(t => t.id === tableId);
  if (!target) return settings;
  const rx = Math.round(at[0] * 10) / 10 || 0;
  const ry = Math.round(at[1] * 10) / 10 || 0;
  if (target.at && target.at[0] === rx && target.at[1] === ry && (target.corner ?? 'top-left') === 'top-left') {
    return settings;
  }
  return {
    ...settings,
    tables: tables.map(t => t.id === tableId ? { ...t, at: [rx, ry] as XY, corner: 'top-left' as const } : t),
  };
}

/** Shift a single view in a SheetLayout by `delta` (sheet mm) for instantaneous 60fps drag previews. */
export function previewLayoutWithViewDelta(layout: SheetLayout, viewId: SheetViewId, delta: XY): SheetLayout {
  const v = layout.views[viewId];
  if (!v || v.hidden || (delta[0] === 0 && delta[1] === 0)) return layout;
  const [dx, dy] = delta;
  return {
    ...layout,
    views: {
      ...layout.views,
      [viewId]: {
        ...v,
        origin: [v.origin[0] + dx, v.origin[1] + dy] as XY,
        box: [v.box[0] + dx, v.box[1] + dy, v.box[2] + dx, v.box[3] + dy] as [number, number, number, number],
      },
    },
  };
}

/** Commit a dragged standard view's cumulative sheet offset into `settings.viewOffsets`. */
export function commitStandardViewDrag(
  settings: DrawingSettings,
  viewId: SheetViewId,
  delta: XY,
): DrawingSettings {
  const prev = settings.viewOffsets?.[viewId] ?? [0, 0];
  const dx = Math.round((prev[0] + delta[0]) * 10) / 10 || 0;
  const dy = Math.round((prev[1] + delta[1]) * 10) / 10 || 0;
  if (dx === prev[0] && dy === prev[1]) return settings;
  const nextOffsets: Partial<Record<SheetViewId, XY>> = { ...(settings.viewOffsets ?? {}) };
  if (dx === 0 && dy === 0) {
    delete nextOffsets[viewId];
  } else {
    nextOffsets[viewId] = [dx, dy];
  }
  if (!Object.keys(nextOffsets).length) {
    const rest = { ...settings };
    delete rest.viewOffsets;
    return rest;
  }
  return { ...settings, viewOffsets: nextOffsets };
}
