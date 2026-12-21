// The standard views and their arrangement on a sheet. The part's Z is up; the front view looks
// along +Y (from -Y), the top view down -Z, the right view along -X, the isometric from the
// front-right-top corner. Third angle puts the top view above the front view and the right view to its
// right; first angle puts the top view below it and the right view to its left. The views in one
// column share their horizontal (model X) mapping, the views in one row their vertical (model Z), so
// they stay in projection with each other.
import { TITLE_EXTRA_HEIGHT } from './metadata';
import type { HiddenLineView } from '@barocss/cad';
import { ALL_VIEW_IDS, isPictorialView, isViewId, PICTORIAL_VIEW_IDS } from './viewIds';
import type {
  DrawingSection,
  DrawingSettings,
  DrawingViews,
  SectionViewId,
  SheetViewId,
  StandardViewId,
  ViewId,
  XY,
} from './types';
import { BREAK_GAP, breakPoint, throughBreaks, unbreakPoint, viewBreaksOf, type ViewBreak } from './breaks';

/**
 * Which side of the part the front view looks from (R14.3b, O7): `y-` (from −Y, the default and every drawing saved
 * before), `x+`, `y+` or `x-`. The top view always looks down Z with the front's horizontal axis kept; the right view
 * is the front turned a quarter to its right; isometric, dimetric, and trimetric look from axonometric directions.
 */
export {
  viewsFor,
  VIEWS,
  ORIENTATIONS,
  allViewsFor,
  dimetricView,
  trimetricView,
  AXONOMETRIC_VIEW_IDS,
  EXTENDED_VIEW_IDS,
  viewProjectionMatrix,
  type Orientation,
} from '@barocss/cad-projection';
import { viewsFor, type Orientation } from '@barocss/cad-projection';
const TOWARD: Record<Orientation, [number, number, number]> = { 'y-': [0, -1, 0], 'x+': [1, 0, 0], 'y+': [0, 1, 0], 'x-': [-1, 0, 0] };
/** The front view's depth (away from the viewer): section A–A's plane is square to it (`section.y` along it). */
export const depthOf = (o: Orientation = 'y-'): [number, number, number] => { const t = TOWARD[o]; return [-t[0] || 0, -t[1] || 0, 0]; };

/** A view's depth (away from its viewer): a principal axis, as its index and sign. */
export function sectionDepth(view: SectionViewId, orientation: Orientation = 'y-'): { k: 0 | 1 | 2; sign: 1 | -1; d: [number, number, number] } {
  const t = viewsFor(orientation)[view].toward, d: [number, number, number] = [-t[0] || 0, -t[1] || 0, -t[2] || 0];
  const k = (d[0] ? 0 : d[1] ? 1 : 2) as 0 | 1 | 2;
  return { k, sign: d[k] > 0 ? 1 : -1, d };
}

/**
 * A section's frame: its depth `d` (a unit vector away from its viewer), the principal axis it is square to (null for
 * an aligned one, O178), and the view it is seen in. A principal section is seen as its view is; an aligned one looks
 * along its own `dir`, with its view's up made square to it (or, that up along `dir`, the view's depth).
 */
export function sectionFrame(s: Pick<DrawingSection, 'view' | 'dir'>, o: Orientation = 'y-'): { d: [number, number, number]; principal: { k: 0 | 1 | 2; sign: 1 | -1 } | null; view: HiddenLineView } {
  const base = viewsFor(o)[s.view];
  if (!s.dir) { const { k, sign, d } = sectionDepth(s.view, o); return { d, principal: { k, sign }, view: base }; }
  const n = Math.hypot(s.dir[0], s.dir[1], s.dir[2]), d: [number, number, number] = [s.dir[0] / n, s.dir[1] / n, s.dir[2] / n];
  const square = (v: readonly number[]): [number, number, number] | null => {
    const t = v[0] * d[0] + v[1] * d[1] + v[2] * d[2], w = [v[0] - t * d[0], v[1] - t * d[1], v[2] - t * d[2]], l = Math.hypot(w[0], w[1], w[2]);
    return l > 1e-6 ? [w[0] / l, w[1] / l, w[2] / l] : null;
  };
  const back = base.toward, up = square(base.up) ?? square([-back[0], -back[1], -back[2]])!;
  return { d, principal: null, view: { toward: [-d[0] || 0, -d[1] || 0, -d[2] || 0], up } };
}

/** Sheet sizes (landscape, mm). */
export const SHEETS = { A4: [297, 210], A3: [420, 297] } as const;
/** Standard scales, largest first (2 = 2:1, 0.5 = 1:2). */
export const SCALES = [10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01];
/** Never round a scale label into a different drawing ratio. Keep conventional integer reductions
 * only when their reciprocal round-trips exactly; otherwise print the stored paper:model value. */
export const scaleLabel = (s: number): string => {
  const denominator = 1 / s;
  return s < 1 && Number.isSafeInteger(denominator) && 1 / denominator === s ? `1:${denominator}` : `${s}:1`;
};

export const MARGIN = 10;
/** The title block, at the frame's lower right. */
export const TITLE_BLOCK = { width: 120, height: 32 };
/** Space between views, and around them inside the drawing area (room for dimensions). */
const GAP = 22, PAD = 14;

/** `hidden`: a view the settings do not show (R14.3, O4): placed nowhere (an empty box at its cell), drawn nowhere. */
/** `breaks` (DR-2): the view's breaks, through which a view point maps before the scale (`toSheet`). */
export interface ViewPlacement { id: SheetViewId | 'section' | 'detail' | 'flat_pattern'; scale: number; origin: XY; box: [number, number, number, number]; hidden?: true; breaks?: ViewBreak[] }
export interface SheetLayout {
  size: [number, number]; scale: number; fits: boolean;
  frame: [number, number, number, number];
  title: [number, number, number, number];
  views: Record<ViewId, ViewPlacement> & Partial<Record<'dimetric' | 'trimetric', ViewPlacement>>;
  /**
   * O148 X1: the sections, each placed in projection with its view: a front's or a right's in a row under the views, in
   * its view's column (one after another along the row where they would meet); a top's beside the top view, on the side
   * away from its neighbour (third angle: left; first angle: right), in its row.
   */
  sections?: SectionPlacement[];
}
export interface SectionPlacement extends ViewPlacement { section: string; of: SectionViewId }
/** A section's extent (view coordinates), for the layout. */
export interface SectionExtent { id: string; view: SectionViewId; min: readonly number[]; max: readonly number[]; /** An aligned section (O178): not broken with its view. */ aligned?: true }

/** A view point (model mm in the view's frame) on the sheet (mm, y down). */
export const toSheet = (v: ViewPlacement, p: readonly number[]): XY => { const q = v.breaks ? breakPoint(v.breaks, p) : p; return [v.origin[0] + v.scale * q[0], v.origin[1] - v.scale * q[1]]; };
export const fromSheet = (v: ViewPlacement, q: readonly number[]): XY => { const p: XY = [(q[0] - v.origin[0]) / v.scale, (v.origin[1] - q[1]) / v.scale]; return v.breaks ? unbreakPoint(v.breaks, p) : p; };

/** Cells [column, row] of each standard view. */
const CELLS: Record<DrawingSettings['projection'], Record<StandardViewId, [number, number]>> = {
  third: { top: [0, 0], iso: [1, 0], front: [0, 1], right: [1, 1] },
  first: { right: [0, 0], front: [1, 0], iso: [0, 1], top: [1, 1] },
};
/** The orthographic views that share a column's horizontal or a row's vertical mapping. */
const SHARED_U: StandardViewId[] = ['front', 'top'], SHARED_V: StandardViewId[] = ['front', 'right'];

/** Sheet mm left between a view's dimensions and the next view's (R14.3). */
const ROOM_CLEAR = 3;
/** Sheet mm a view's name takes under it (and its dimensions). */
const LABEL_ROOM = 7;

/**
 * `sections`: the extents of the sections (view coordinates; a single extent is section A–A on the front, as older
 * callers give it). Views the settings do not show take
 * no room; `settings.room` (sheet mm beside each view's sides, for its dimensions, R14.3) widens the gaps between the
 * views and the margins round them where it is more than they give already. Without either, the layout is as before.
 * DR-2: `settings.breaks` shorten the orthographic views they cross (and their principal sections) by the bands taken out,
 * each leaving BREAK_GAP sheet mm, so a long part takes a larger scale; each placement carries its breaks for `toSheet`.
 */
export function layoutSheet(views: DrawingViews, settings: DrawingSettings, sectionsIn?: readonly SectionExtent[] | { min: readonly number[]; max: readonly number[] }): SheetLayout {
  const sections: readonly SectionExtent[] = !sectionsIn ? [] : 'min' in sectionsIn ? [{ id: 'A', view: 'front', min: sectionsIn.min, max: sectionsIn.max }] : sectionsIn;
  const [W, H] = SHEETS[settings.sheet];
  const frame: SheetLayout['frame'] = [MARGIN, MARGIN, W - MARGIN, H - MARGIN];
  const title: SheetLayout['title'] = [frame[2] - TITLE_BLOCK.width, frame[3] - TITLE_BLOCK.height - (settings.titleBlock?.template === 'extended' ? TITLE_EXTRA_HEIGHT : 0), frame[2], frame[3]];
  // The drawing area: the frame above the title block's band.
  const area = [frame[0] + PAD, frame[1] + PAD, frame[2] - PAD, title[1] - PAD];
  const cells = CELLS[settings.projection];
  const shown = (id: SheetViewId) => (settings.sheetContext ? !!settings.views?.includes(id) : (!settings.views ? isViewId(id) : settings.views.includes(id) || id === 'front' || id === 'top')) && !!views[id];
  const shownPictorial = PICTORIAL_VIEW_IDS.filter(shown);
  const cellMap: Partial<Record<SheetViewId, [number, number]>> = {
    front: cells.front,
    top: cells.top,
    right: cells.right,
    iso: cells.iso,
  };
  if (shownPictorial.length > 0) {
    cellMap[shownPictorial[0]] = cells.iso;
    for (let i = 1; i < shownPictorial.length; i++) cellMap[shownPictorial[i]] = [2, i - 1];
  }
  const numCols = shownPictorial.length > 1 ? 3 : 2;
  const ids = ALL_VIEW_IDS.filter(id => shown(id) && cellMap[id] !== undefined);
  // (DR-2: a view's breaks at a scale — the gap BREAK_GAP sheet mm, in model mm — and its extent through them.)
  const breaksOf = (id: SheetViewId | SectionViewId, s?: number): ViewBreak[] => isPictorialView(id) || !views[id] || !settings.breaks?.length ? [] : viewBreaksOf(views[id]!, settings.breaks).map(b => ({ ...b, gap: s ? BREAK_GAP / s : 0 }));
  const ext = (id: SheetViewId, s?: number) => {
    const pr = views[id]!;
    return spanThrough(pr.min, pr.max, breaksOf(id, s));
  };
  // Column widths and row heights in model mm: a shared mapping spans the union of its views.
  const shared = (id: SheetViewId, list: readonly SheetViewId[], col: boolean) => list.includes(id) && list.some(o => o !== id && shown(o) && cellMap[o]?.[col ? 0 : 1] === cellMap[id]?.[col ? 0 : 1]);
  const spans = (s?: number) => {
    const colU: [number, number][] = Array.from({ length: numCols }, () => [Infinity, -Infinity]), colW = Array<number>(numCols).fill(0);
    const rowV: [number, number][] = [[Infinity, -Infinity], [Infinity, -Infinity]], rowH = [0, 0];
    for (const id of ids) {
      const [c, r] = cellMap[id]!, e = ext(id, s);
      if (shared(id, SHARED_U, true)) { colU[c] = [Math.min(colU[c][0], e.u[0]), Math.max(colU[c][1], e.u[1])]; }
      colW[c] = Math.max(colW[c], e.u[1] - e.u[0]);
      if (shared(id, SHARED_V, false)) { rowV[r] = [Math.min(rowV[r][0], e.v[0]), Math.max(rowV[r][1], e.v[1])]; }
      rowH[r] = Math.max(rowH[r], e.v[1] - e.v[0]);
    }
    for (let k = 0; k < numCols; k++) { if (colU[k][0] < colU[k][1]) colW[k] = Math.max(colW[k], colU[k][1] - colU[k][0]); }
    for (const k of [0, 1]) { if (rowV[k][0] < rowV[k][1]) rowH[k] = Math.max(rowH[k], rowV[k][1] - rowV[k][0]); }
    return { colU, colW, rowV, rowH };
  };
  // Room for dimensions: what the views of a column or row need beside them, against what the gap and margins give.
  const need = (id: SheetViewId, side: 'above' | 'below' | 'left' | 'right') => settings.room?.[id]?.[side] ?? 0;
  const most = (pick: (id: SheetViewId) => boolean, side: 'above' | 'below' | 'left' | 'right') => Math.max(0, ...ids.filter(pick).map(id => need(id, side) + (side === 'below' ? LABEL_ROOM : 0)));
  const inCol = (c: number) => (id: SheetViewId) => cellMap[id]?.[0] === c, inRow = (r: number) => (id: SheetViewId) => cellMap[id]?.[1] === r;
  const room = !!settings.room;
  const colGap = room ? Math.max(GAP, most(inCol(0), 'right') + most(inCol(1), 'left') + ROOM_CLEAR) : GAP;
  const col2Gap = numCols > 2 ? (room ? Math.max(GAP, most(inCol(1), 'right') + most(inCol(2), 'left') + ROOM_CLEAR) : GAP) : 0;
  const rowGap = room ? Math.max(GAP, most(inRow(0), 'below') + most(inRow(1), 'above') + ROOM_CLEAR) : GAP;
  const outer = { left: room ? Math.max(0, most(inCol(0), 'left') - PAD + ROOM_CLEAR) : 0, right: room ? Math.max(0, most(inCol(numCols - 1), 'right') - PAD + ROOM_CLEAR) : 0,
    top: room ? Math.max(0, most(inRow(0), 'above') - PAD + ROOM_CLEAR) : 0, bottom: room ? Math.max(0, most(inRow(1), 'below') - PAD + ROOM_CLEAR) : 0 };
  // The front's and the right's sections take a third row under the views (past the front view's dimensions); the
  // top's a column beside the top view, on the side away from its neighbour.
  const below = sections.filter(x => x.view !== 'top'), beside = sections.filter(x => x.view === 'top'), side = cells.top[0] === 0 ? 'left' : 'right';
  // (A principal section is broken as its view is — the same mapping, so it stays in projection; an aligned one is not.)
  const secBreaks = (x: SectionExtent, s?: number) => x.aligned ? [] : breaksOf(x.view, s);
  const secSpan = (x: SectionExtent, s?: number) => spanThrough(x.min, x.max, secBreaks(x, s));
  const widthOf = (x: SectionExtent, s?: number) => { const e = secSpan(x, s); return e.u[1] - e.u[0]; };
  const secNeed = (secId: string, sideKey: 'above' | 'below' | 'left' | 'right') =>
    (settings.room as Record<string, Partial<Record<'above' | 'below' | 'left' | 'right', number>>> | undefined)?.[`section:${secId}`]?.[sideKey] ?? 0;
  const maxBelowSecAbove = below.length ? Math.max(0, ...below.map(x => secNeed(x.id, 'above'))) : 0;
  const maxBelowSecBelow = below.length ? Math.max(0, ...below.map(x => secNeed(x.id, 'below'))) : 0;
  const secGap = room ? Math.max(GAP, need('front', 'below') + LABEL_ROOM + maxBelowSecAbove + ROOM_CLEAR) : GAP;
  const secH = (s?: number) => Math.max(0, ...below.map(x => { const e = secSpan(x, s); return e.v[1] - e.v[0]; })),
    extraH = (s: number) => below.length ? s * secH(s) + secGap + (room && maxBelowSecBelow > 0 ? maxBelowSecBelow + LABEL_ROOM : 0) : 0;
  const sideW = (s: number) => beside.reduce((w, x) => w + s * widthOf(x, s) + GAP, 0);
  // (Two or more in the row: their widths count, one after another; one alone keeps to its view's column.)
  const rowW = (s: number) => below.length > 1 ? below.reduce((w, x) => w + s * widthOf(x, s), 0) + GAP * (below.length - 1) : 0;
  const viewsW = (s: number) => { const { colW } = spans(s); return Math.max(s * colW.reduce((a, b) => a + b, 0) + colGap + col2Gap, rowW(s)); };
  const fitsAt = (s: number) => { const { rowH } = spans(s); return viewsW(s) + sideW(s) + outer.left + outer.right <= area[2] - area[0] && s * (rowH[0] + rowH[1]) + rowGap + outer.top + outer.bottom + extraH(s) <= area[3] - area[1]; };
  const scale = settings.scale ?? SCALES.find(fitsAt) ?? SCALES[SCALES.length - 1];
  const { colU, colW, rowV, rowH } = spans(scale);
  const totalW = viewsW(scale) + sideW(scale) + outer.left + outer.right, totalH = scale * (rowH[0] + rowH[1]) + rowGap + outer.top + outer.bottom + extraH(scale);
  const hasAutoBom = !!settings.tables?.some(t => !t.at && t.from === 'bom');
  const slackX = Math.max(0, area[2] - area[0] - totalW);
  const slackY = Math.max(0, area[3] - area[1] - totalH);
  // When an auto-placed BOM table is active, bias standard views toward the lower-left of the sheet:
  // tighten the left margin and, when the entire view grid clears the title block horizontally, extend
  // vertically into the unused lower-left band beside the title block so a wide top-right area stays
  // open for an intact multi-row BOM table instead of splitting it into blocks.
  const centeredX0 = area[0] + slackX / 2 + outer.left + (side === 'left' ? sideW(scale) : 0);
  const leftPad = room && outer.left > 0 ? PAD : 10;
  const autoBomX0 = frame[0] + leftPad + outer.left + (side === 'left' ? sideW(scale) : 0);
  const viewsClearTitle = hasAutoBom && (frame[0] + leftPad + totalW <= title[0] - ROOM_CLEAR);
  const lowerLeftBottom = viewsClearTitle ? frame[3] - PAD : area[3];
  const autoBomSlackY = Math.max(0, lowerLeftBottom - area[1] - totalH);
  const x0 = hasAutoBom ? Math.min(centeredX0, autoBomX0) : centeredX0,
    y0 = area[1] + (hasAutoBom ? autoBomSlackY : slackY / 2) + outer.top;
  const colX = [x0, x0 + scale * colW[0] + colGap, ...(numCols > 2 ? [x0 + scale * (colW[0] + colW[1]) + colGap + col2Gap] : [])];
  const rowY = [y0, y0 + scale * rowH[0] + rowGap];
  const placed = {} as SheetLayout['views'];
  for (const id of ALL_VIEW_IDS) {
    if (!views[id] && (id === 'dimetric' || id === 'trimetric')) continue;
    const [c, r] = cellMap[id] ?? cells.iso;
    if (!shown(id)) { placed[id] = { id, scale, origin: [colX[c], rowY[r]], box: [colX[c], rowY[r], colX[c], rowY[r]], hidden: true }; continue; }
    const e = ext(id, scale), breaks = breaksOf(id, scale);
    const baseOx = shared(id, SHARED_U, true) ? colX[c] + scale * (colW[c] - (colU[c][1] - colU[c][0])) / 2 - scale * colU[c][0]
      : colX[c] + (scale * colW[c] - scale * (e.u[1] - e.u[0])) / 2 - scale * e.u[0];
    const baseOy = shared(id, SHARED_V, false) ? rowY[r] + scale * (rowH[r] - (rowV[r][1] - rowV[r][0])) / 2 + scale * rowV[r][1]
      : rowY[r] + (scale * rowH[r] - scale * (e.v[1] - e.v[0])) / 2 + scale * e.v[1];
    const off = settings.viewOffsets?.[id];
    const ox = baseOx + (off ? off[0] : 0);
    const oy = baseOy + (off ? off[1] : 0);
    placed[id] = { id, scale, origin: [ox, oy], box: [ox + scale * e.u[0], oy - scale * e.v[1], ox + scale * e.u[1], oy - scale * e.v[0]], ...(breaks.length ? { breaks } : {}) };
  }
  const placedSections: SectionPlacement[] = [];
  const at = (x: SectionExtent, ox: number, oy: number): SectionPlacement => {
    const e = secSpan(x, scale), breaks = secBreaks(x, scale);
    return { id: 'section', section: x.id, of: x.view, scale, origin: [ox, oy], box: [ox + scale * e.u[0], oy - scale * e.v[1], ox + scale * e.u[1], oy - scale * e.v[0]], ...(breaks.length ? { breaks } : {}) };
  };
  // (Under the views: each in its view's column, moved along the row past the one before where they would meet.)
  let rowEnd = -Infinity;
  for (const x of below) {
    const e = secSpan(x, scale);
    let ox = placed[x.view].origin[0];
    if (ox + scale * e.u[0] < rowEnd + GAP) ox = rowEnd + GAP - scale * e.u[0];
    const p = at(x, ox, rowY[1] + scale * rowH[1] + secGap + scale * e.v[1]);
    placedSections.push(p); rowEnd = p.box[2];
  }
  // (Beside the top view: outward from it, in its row.)
  let edge = side === 'left' ? placed.top.box[0] : placed.top.box[2];
  for (const x of beside) {
    const e = secSpan(x, scale), w = scale * (e.u[1] - e.u[0]), ox = side === 'left' ? edge - GAP - scale * e.u[1] : edge + GAP - scale * e.u[0];
    const p = at(x, ox, placed.top.origin[1]);
    placedSections.push(p); edge = side === 'left' ? edge - GAP - w : edge + GAP + w;
  }
  const order = new Map(sections.map((x, k) => [x.id, k]));
  placedSections.sort((a, b) => order.get(a.section)! - order.get(b.section)!);
  return { size: [W, H], scale, fits: fitsAt(scale), frame, title, views: placed, ...(placedSections.length ? { sections: placedSections } : {}) };
}
/** An extent's corners through breaks: its horizontal and vertical spans as drawn (view coordinates before the scale). */
function spanThrough(min: readonly number[], max: readonly number[], breaks: readonly ViewBreak[]): { u: [number, number]; v: [number, number] } {
  return { u: [throughBreaks(breaks, 0, min[0]), throughBreaks(breaks, 0, max[0])], v: [throughBreaks(breaks, 1, min[1]), throughBreaks(breaks, 1, max[1])] };
}

export {
  readDrawingViewState,
  readDrawingViewStates,
  checkDrawingViewStateInput,
  checkSavedDrawingViewStates,
  applyAssemblyPositionToDoc,
  detectMovedOccurrenceIds,
  evaluateDrawingViewWithState,
  effectiveViewStateOf,
  type DrawingViewStateDiagnostic,
  type DrawingViewStateDiagnosticCode,
  type EvaluateViewWithStateOptions,
  type EvaluateViewWithStateResult,
} from './viewState';
