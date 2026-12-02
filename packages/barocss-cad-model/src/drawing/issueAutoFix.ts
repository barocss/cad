// Auto-fix search, placement verification, section suggestion, and fix application for drawing issues.
import type { BrepProjection } from '@barocss/cad';
import { autoDimensions } from './auto';
import {
  betterScore, CLEAR, fixScore, linearMarkPolygon, linearPolygonsOverlap, MOVE_ROWS, onOtherView,
  otherViewAreas, placedOf, quadsOverlap, ROW, same, segmentHitsQuad, SegmentGrid, segments,
  TABLE_CLASH, textBox, type DrawingFix, type DrawingIssue, type IssueContext, type Placed, type Quad,
} from './collision2d';
import { fmtMM, type Resolved } from './dimensions';
import { frameMarks } from './sheetAnnotations';
import { dimensionMarks } from './sheetDimensions';
import { tableRoom } from './sheetPacking';
import { add, basicBox, dot2, PENS, placementOf, projectionOf, sub, unit, type Mark, type MarkGroup, type Sheet } from './sheetTypes';
import { presetFor } from './standard';
import {
  ALL_VIEW_IDS, nextSectionId, reservedSectionLetters, SECTION_VIEWS, sectionsOf, VIEW_IDS, withSections,
  type DimPoint, type DimView, type DrawingDimension, type DrawingSettings, type DrawingViews,
  type PictorialViewId, type ViewId, type XY,
} from './types';
import { SCALES, sectionDepth, toSheet } from './views';

export type IssueEvaluator = (ctx: IssueContext) => DrawingIssue[];

const AUTO_LINEAR_MOVE_TRIES = 64;
const SHEET_GRID_CELL = 10;
const SHEET_GRID_MAX_CELLS = 64;

const gridKey = (x: number, y: number) => ((x + 32768) & 0xffff) * 65536 + ((y + 32768) & 0xffff);

function polyBounds(poly: readonly XY[]): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
  }
  return [x0, y0, x1, y1];
}

interface NonTextEntry {
  group: MarkGroup;
  mark: Mark;
  poly: readonly XY[] | null;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function pushNonTextEntry(entries: NonTextEntry[], group: MarkGroup, m: Mark): void {
  if (m.kind === 'line') {
    const dx = m.b[0] - m.a[0], dy = m.b[1] - m.a[1], length = Math.hypot(dx, dy), half = PENS[m.pen].width / 2;
    const pad = length > 1e-8 ? (Math.abs(dx) + Math.abs(dy)) * half / length : half;
    const x0 = m.a[0] < m.b[0] ? m.a[0] : m.b[0], x1 = m.a[0] > m.b[0] ? m.a[0] : m.b[0];
    const y0 = m.a[1] < m.b[1] ? m.a[1] : m.b[1], y1 = m.a[1] > m.b[1] ? m.a[1] : m.b[1];
    entries.push({ group, mark: m, poly: null, x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad });
    return;
  }
  if (m.kind === 'arc') {
    const rx = Math.hypot(m.u[0], m.v[0]), ry = Math.hypot(m.u[1], m.v[1]), pad = PENS[m.pen].width / 2;
    entries.push({ group, mark: m, poly: null, x0: m.center[0] - rx - pad, y0: m.center[1] - ry - pad, x1: m.center[0] + rx + pad, y1: m.center[1] + ry + pad });
    return;
  }
  if (m.kind === 'fill') {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < m.points.length; i++) {
      const pt = m.points[i];
      if (pt[0] < x0) x0 = pt[0]; if (pt[0] > x1) x1 = pt[0];
      if (pt[1] < y0) y0 = pt[1]; if (pt[1] > y1) y1 = pt[1];
    }
    entries.push({ group, mark: m, poly: null, x0, y0, x1, y1 });
    return;
  }
  if (m.kind === 'polyline') {
    const half = PENS[m.pen].width / 2;
    const pad = m.role === 'frame' ? half * 1.5 : half;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < m.points.length; i++) {
      const pt = m.points[i];
      if (pt[0] < x0) x0 = pt[0]; if (pt[0] > x1) x1 = pt[0];
      if (pt[1] < y0) y0 = pt[1]; if (pt[1] > y1) y1 = pt[1];
    }
    entries.push({ group, mark: m, poly: null, x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad });
    return;
  }
  const poly = linearMarkPolygon(m);
  const [x0, y0, x1, y1] = polyBounds(poly);
  entries.push({ group, mark: m, poly, x0, y0, x1, y1 });
}

interface TextGroupEntry {
  group: MarkGroup;
  boxes: Quad[];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

class SpatialBoxIndex {
  private readonly cells = new Map<number, number[]>();
  private readonly globals: number[] = [];
  private seen: Uint32Array;
  private stamp = 0;

  constructor(private readonly boxes: readonly { x0: number; y0: number; x1: number; y1: number }[], private readonly cellSize = SHEET_GRID_CELL) {
    this.seen = new Uint32Array(boxes.length);
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (!Number.isFinite(b.x0)) continue;
      const x0 = Math.floor(b.x0 / cellSize), x1 = Math.floor(b.x1 / cellSize);
      const y0 = Math.floor(b.y0 / cellSize), y1 = Math.floor(b.y1 / cellSize);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > SHEET_GRID_MAX_CELLS) {
        this.globals.push(i);
      } else {
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
          const k = gridKey(x, y), list = this.cells.get(k);
          if (list) list.push(i); else this.cells.set(k, [i]);
        }
      }
    }
  }

  private nextStamp(): number {
    this.stamp++;
    if (this.stamp >= 0xfffffff0) { this.seen.fill(0); this.stamp = 1; }
    return this.stamp;
  }

  findHit(x0: number, y0: number, x1: number, y1: number, pad: number, pred: (index: number) => boolean): boolean {
    const st = this.nextStamp();
    const qx0 = x0 - pad, qy0 = y0 - pad, qx1 = x1 + pad, qy1 = y1 + pad;
    for (let i = 0; i < this.globals.length; i++) {
      const idx = this.globals[i];
      if (this.seen[idx] === st) continue;
      this.seen[idx] = st;
      const b = this.boxes[idx];
      if (b.x1 < qx0 || b.x0 > qx1 || b.y1 < qy0 || b.y0 > qy1) continue;
      if (pred(idx)) return true;
    }
    const cx0 = Math.floor(qx0 / this.cellSize), cx1 = Math.floor(qx1 / this.cellSize);
    const cy0 = Math.floor(qy0 / this.cellSize), cy1 = Math.floor(qy1 / this.cellSize);
    for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) {
      const bucket = this.cells.get(gridKey(cx, cy));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const idx = bucket[i];
        if (this.seen[idx] === st) continue;
        this.seen[idx] = st;
        const b = this.boxes[idx];
        if (b.x1 < qx0 || b.x0 > qx1 || b.y1 < qy0 || b.y0 > qy1) continue;
        if (pred(idx)) return true;
      }
    }
    return false;
  }
}

interface SheetAutoFixCache {
  groupCount: number;
  marksRefs: readonly (readonly Mark[])[];
  marksLens: readonly number[];
  nonViewMarks: { index: number; snapshot: readonly Mark[] }[];
  dimGroups: Map<string, MarkGroup>;
  controlById: Map<string, MarkGroup[]>;
  nonTextEntries: NonTextEntry[];
  nonTextIndex: SpatialBoxIndex;
  textEntries: TextGroupEntry[];
  textIndex: SpatialBoxIndex;
  viewGrid?: SegmentGrid;
  immutableBuilt?: {
    texts: TextGroupEntry[];
    textIndex: SpatialBoxIndex;
    linesGrid: SegmentGrid;
    otherAreas: Map<string, readonly [number, number, number, number][]>;
  };
}

const sheetAutoFixCache = new WeakMap<Sheet, SheetAutoFixCache>();

function getSheetCache(sheet: Sheet): SheetAutoFixCache {
  const groups = sheet.groups;
  const cached = sheetAutoFixCache.get(sheet);
  if (cached && cached.groupCount === groups.length) {
    let valid = true;
    for (let i = 0; i < groups.length; i++) {
      if (groups[i].marks !== cached.marksRefs[i] || groups[i].marks.length !== cached.marksLens[i]) {
        valid = false;
        break;
      }
    }
    if (valid) {
      for (let i = 0; i < cached.nonViewMarks.length; i++) {
        const entry = cached.nonViewMarks[i];
        const m = groups[entry.index].marks;
        const snap = entry.snapshot;
        for (let j = 0; j < m.length; j++) {
          if (m[j] !== snap[j]) { valid = false; break; }
        }
        if (!valid) break;
      }
    }
    if (valid) return cached;
  }
  const marksRefs: (readonly Mark[])[] = new Array(groups.length);
  const marksLens: number[] = new Array(groups.length);
  const nonViewMarks: { index: number; snapshot: readonly Mark[] }[] = [];
  const dimGroups = new Map<string, MarkGroup>();
  const controlById = new Map<string, MarkGroup[]>();
  const nonTextEntries: NonTextEntry[] = [];
  const textEntries: TextGroupEntry[] = [];

  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    marksRefs[i] = g.marks;
    marksLens[i] = g.marks.length;
    if (g.role !== 'view' && g.role !== 'frame' && g.role !== 'title') {
      nonViewMarks.push({ index: i, snapshot: g.marks.slice() });
    }
    if (g.role === 'dimension' && g.id !== undefined && g.view !== undefined) {
      const key = `${g.view}\0${g.id}`;
      if (!dimGroups.has(key)) dimGroups.set(key, g);
    } else if (g.role === 'control' && !g.standaloneFrame && g.id !== undefined) {
      const list = controlById.get(g.id);
      if (list) list.push(g); else controlById.set(g.id, [g]);
    }
    if (g.role !== 'frame' && g.role !== 'title') {
      for (let j = 0; j < g.marks.length; j++) {
        const m = g.marks[j];
        if (m.kind !== 'text') pushNonTextEntry(nonTextEntries, g, m);
      }
    }
    if (g.standaloneFrame || g.role === 'dimension' || g.role === 'note' || g.role === 'label' || g.role === 'datum' || g.role === 'control' || g.role === 'table' || g.role === 'weld' || g.role === 'balloon') {
      const boxes: Quad[] = [];
      let tx0 = Infinity, ty0 = Infinity, tx1 = -Infinity, ty1 = -Infinity;
      if (g.role === 'table') {
        let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
        for (const m of g.marks) for (const [x, y] of m.kind === 'text' ? textBox(m) : m.kind === 'line' ? [m.a, m.b] : []) {
          if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
        }
        if (Number.isFinite(bx0)) {
          boxes.push([[bx0, by0], [bx1, by0], [bx1, by1], [bx0, by1]]);
          tx0 = bx0; ty0 = by0; tx1 = bx1; ty1 = by1;
        }
      } else {
        for (const m of g.marks) if (m.kind === 'text') {
          const b = textBox(m);
          boxes.push(b);
          for (let k = 0; k < 4; k++) {
            const pt = b[k];
            if (pt[0] < tx0) tx0 = pt[0]; if (pt[0] > tx1) tx1 = pt[0];
            if (pt[1] < ty0) ty0 = pt[1]; if (pt[1] > ty1) ty1 = pt[1];
          }
        }
      }
      if (boxes.length) textEntries.push({ group: g, boxes, x0: tx0, y0: ty0, x1: tx1, y1: ty1 });
    }
  }
  const entry: SheetAutoFixCache = {
    groupCount: groups.length,
    marksRefs,
    marksLens,
    nonViewMarks,
    dimGroups,
    controlById,
    nonTextEntries,
    nonTextIndex: new SpatialBoxIndex(nonTextEntries),
    textEntries,
    textIndex: new SpatialBoxIndex(textEntries),
  };
  sheetAutoFixCache.set(sheet, entry);
  return entry;
}

export function linearPayloadGeometryClash(ctx: IssueContext, id: string | undefined, view: DimView | PictorialViewId | undefined): boolean {
  let r: Resolved | undefined; for (const d of ctx.sheet.dimensions) if (d.ok && d.kind === 'linear' && d.dim.id === id && d.dim.view === view) { r = d; break; }
  if (!r?.ok || r.kind !== 'linear') return false;
  const cache = getSheetCache(ctx.sheet);
  const group = id !== undefined && view !== undefined ? cache.dimGroups.get(`${view}\0${id}`) : undefined;
  if (!group) return false;
  const moving: Mark[] = [];
  for (const m of group.marks) {
    if (m.kind === 'text' || (m.kind === 'polyline' && m.role === 'frame')) moving.push(m);
  }
  for (const f of ctx.settings.frames ?? []) if (f.dim === id) {
    const matches = cache.controlById.get(f.id);
    if (matches) for (const g of matches) moving.push(...g.marks);
  }
  const movingSet = new Set<Mark>(moving);
  const polys: { poly: readonly XY[]; x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const m of moving) {
    const poly = linearMarkPolygon(m);
    const [x0, y0, x1, y1] = polyBounds(poly);
    polys.push({ poly, x0, y0, x1, y1 });
  }
  for (let i = 0; i < polys.length; i++) {
    const p = polys[i];
    const hit = cache.nonTextIndex.findHit(p.x0, p.y0, p.x1, p.y1, 1e-4, idx => {
      const e = cache.nonTextEntries[idx];
      if (movingSet.has(e.mark)) return false;
      return linearPolygonsOverlap(p.poly, e.poly ??= linearMarkPolygon(e.mark));
    });
    if (hit) return true;
  }
  return false;
}

function rulerClearOfOtherText(sheet: Sheet, id: string, view: DimView): boolean {
  const cache = getSheetCache(sheet);
  const own = cache.dimGroups.get(`${view}\0${id}`);
  if (!own) return false;
  const placed = placedOf(own);
  let ownX0 = Infinity, ownY0 = Infinity, ownX1 = -Infinity, ownY1 = -Infinity;
  const markPolys: { poly: readonly XY[]; x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const mark of own.marks) if (mark.kind !== 'text') {
    const poly = linearMarkPolygon(mark);
    const [x0, y0, x1, y1] = polyBounds(poly);
    markPolys.push({ poly, x0, y0, x1, y1 });
    if (x0 < ownX0) ownX0 = x0; if (x1 > ownX1) ownX1 = x1;
    if (y0 < ownY0) ownY0 = y0; if (y1 > ownY1) ownY1 = y1;
  }
  if (!Number.isFinite(ownX0)) return true;
  const blocked = cache.textIndex.findHit(ownX0, ownY0, ownX1, ownY1, CLEAR + 1e-4, idx => {
    const other = cache.textEntries[idx];
    if (other.group === own) return false;
    for (let b = 0; b < other.boxes.length; b++) {
      const box = other.boxes[b];
      for (let l = 0; l < placed.lines.length; l++) {
        const [pa, pb] = placed.lines[l];
        if (segmentHitsQuad(pa, pb, box)) return true;
      }
      for (let m = 0; m < markPolys.length; m++) {
        if (linearPolygonsOverlap(markPolys[m].poly, box)) return true;
      }
    }
    return false;
  });
  return !blocked;
}

function issueIdentity(issue: DrawingIssue): string {
  return JSON.stringify([issue.code, issue.severity, issue.message, issue.view, issue.dims, issue.notes, issue.tables, issue.datumTargets, issue.frames, issue.welds]);
}

function issuesNotAdded(before: readonly DrawingIssue[], after: readonly DrawingIssue[]): boolean {
  const held = new Map<string, number>();
  for (const issue of before) { const key = issueIdentity(issue); held.set(key, (held.get(key) ?? 0) + 1); }
  for (const issue of after) { const key = issueIdentity(issue), count = held.get(key) ?? 0; if (!count) return false; held.set(key, count - 1); }
  return true;
}

function rightDimensionGroup(sheet: Sheet, id: string): MarkGroup | undefined {
  return sheet.groups.find(g => g.role === 'dimension' && g.id === id && g.view === 'right');
}

function boxedRightRulerClash(sheet: Sheet, id: string): boolean {
  const group = rightDimensionGroup(sheet, id);
  const frame = group?.marks.find(m => m.kind === 'polyline' && m.role === 'frame');
  const ruler = group?.marks.find(m => m.kind === 'line' && m.role === 'dimension');
  return !!(frame && ruler && linearPolygonsOverlap(linearMarkPolygon(frame), linearMarkPolygon(ruler)));
}

function boxedRightRulerClear(ctx: IssueContext, id: string): boolean {
  const right = ctx.layout.views.right, group = rightDimensionGroup(ctx.sheet, id);
  if (right.hidden || !group) return false;
  const strokes = group.marks.filter(m =>
    (m.kind === 'line' && (m.role === 'dimension' || m.role === 'extension' || m.role === 'leader')) || (m.kind === 'fill' && m.head));
  const pad = PENS.visible.width / 2;
  const areas = otherViewAreas(ctx.layout, ctx.sheet, 'right').map(([x0, y0, x1, y1]): Quad =>
    [[x0 - pad, y0 - pad], [x1 + pad, y0 - pad], [x1 + pad, y1 + pad], [x0 - pad, y1 + pad]]);
  return strokes.length > 0 && strokes.every(mark => {
    const ink = linearMarkPolygon(mark);
    const ruler = mark.kind === 'fill' || (mark.kind === 'line' && mark.role === 'dimension');
    return (!ruler || ink.every(([, y]) => y < right.box[1] - pad)) &&
      areas.every(area => !linearPolygonsOverlap(ink, area));
  });
}

interface ImmutablePreFilter {
  viewGrid: SegmentGrid;
  immutableTexts: TextGroupEntry[];
  immutableTextIndex: SpatialBoxIndex;
  immutableLinesGrid: SegmentGrid;
  otherViewQuads: Map<string, readonly Quad[]>;
  otherViewAreasMap: Map<string, readonly [number, number, number, number][]>;
}

const preFilterCache = new WeakMap<Sheet, { groupCount: number; marksRefs: readonly (readonly Mark[])[]; marksLens: readonly number[]; data: ImmutablePreFilter }>();

function getPreFilter(ctx: IssueContext): ImmutablePreFilter {
  const sheet = ctx.sheet, groups = sheet.groups;
  const cached = preFilterCache.get(sheet);
  if (cached && cached.groupCount === groups.length) {
    let valid = true;
    for (let i = 0; i < groups.length; i++) {
      if (groups[i].marks !== cached.marksRefs[i] || groups[i].marks.length !== cached.marksLens[i]) { valid = false; break; }
    }
    if (valid) return cached.data;
  }
  const cache = getSheetCache(sheet);
  const preset = presetFor(ctx.settings);
  const dimByKey = new Map<string, Extract<Resolved, { ok: true }>>();
  for (const r of sheet.dimensions) if (r.ok) dimByKey.set(`${r.dim.view}\0${r.dim.id}`, r);
  const attachedDimIds = new Set<string>();
  for (const f of ctx.settings.frames ?? []) if (f.dim !== undefined) attachedDimIds.add(f.dim);

  // Determine which linear dimensions are guaranteed not to move in placeShortLinearText (line 228).
  const fixedLinearGroups = new Set<MarkGroup>();
  const allowManualArrows = ctx.settings.scope?.kind !== 'assembly';
  for (const r of sheet.dimensions) {
    if (!r.ok || r.kind !== 'linear') continue;
    const g = cache.dimGroups.get(`${r.dim.view}\0${r.dim.id}`);
    const v = placementOf(ctx.layout, sheet, r.dim.view);
    if (!g || !v || v.hidden || r.dim.basic || attachedDimIds.has(r.dim.id) || r.dim.tol !== undefined || r.dim.arrowPlacement) continue;
    const rawMarks = dimensionMarks(v, r, preset, allowManualArrows);
    const moving: Mark[] = [], fixed: Mark[] = [];
    let dimLines = 0, heads = 0, ok = true;
    for (const m of rawMarks) {
      if (m.kind === 'text') moving.push(m);
      else if (m.kind === 'line' && (m.role === 'extension' || m.role === 'dimension')) { fixed.push(m); if (m.role === 'dimension') dimLines++; }
      else if (m.kind === 'fill' && m.head) { fixed.push(m); heads++; }
      else { ok = false; break; }
    }
    if (!ok || dimLines !== 1 || heads !== 2 || !moving.length) continue;
    let tip0: XY | undefined, tip1: XY | undefined;
    for (const m of fixed) if (m.kind === 'fill' && m.head) { if (!tip0) tip0 = m.head.tip; else tip1 = m.head.tip; }
    if (!tip0 || !tip1) continue;
    const span = sub(tip1, tip0), length = Math.hypot(span[0], span[1]);
    if (length < 1e-8) continue;
    const axis: XY = [span[0] / length, span[1] / length], middle = add(tip0, span, 0.5), origin = dot2(middle, axis);
    let boxX0 = Infinity, boxY0 = Infinity, boxX1 = -Infinity, boxY1 = -Infinity;
    const movingPolys: Quad[] = [];
    for (const m of moving) {
      if (m.kind !== 'text') continue;
      const b = textBox(m);
      movingPolys.push(b);
      for (let k = 0; k < 4; k++) {
        if (b[k][0] < boxX0) boxX0 = b[k][0]; if (b[k][0] > boxX1) boxX1 = b[k][0];
        if (b[k][1] < boxY0) boxY0 = b[k][1]; if (b[k][1] > boxY1) boxY1 = b[k][1];
      }
    }
    const [fx0, fy0, fx1, fy1] = ctx.layout.frame;
    if (boxX0 < fx0 - 1e-8 || boxY0 < fy0 - 1e-8 || boxX1 > fx1 + 1e-8 || boxY1 > fy1 + 1e-8) continue;
    const ax0 = boxX0 * axis[0], ax1 = boxX1 * axis[0], ay0 = boxY0 * axis[1], ay1 = boxY1 * axis[1];
    const along0 = Math.min(ax0, ax1) + Math.min(ay0, ay1), along1 = Math.max(ax0, ax1) + Math.max(ay0, ay1);
    const inside = length >= 2 * preset.arrowLength + 1, free = inside ? length / 2 - preset.arrowLength : length / 2;
    if (along0 < origin - free || along1 > origin + free) continue;
    let blocked = false;
    for (const fm of fixed) {
      const fPoly = linearMarkPolygon(fm);
      for (const mp of movingPolys) if (linearPolygonsOverlap(mp, fPoly)) { blocked = true; break; }
      if (blocked) break;
    }
    if (!blocked) fixedLinearGroups.add(g);
  }

  const viewLines: [XY, XY][] = [];
  const immutableLines: [XY, XY][] = [];
  const immutableTexts: TextGroupEntry[] = [];
  const textEntryByGroup = new Map<MarkGroup, TextGroupEntry>();
  for (const te of cache.textEntries) textEntryByGroup.set(te.group, te);

  for (const g of groups) {
    if (g.role === 'view' || g.role === 'section' || g.role === 'detail') {
      for (const m of g.marks) segments(m, viewLines);
      continue;
    }
    // View labels on a view can shift vertically if a dimension in that view moves below the view.
    if (g.role === 'label') continue;
    if (g.role === 'dimension') {
      const r = g.id !== undefined && g.view !== undefined ? dimByKey.get(`${g.view}\0${g.id}`) : undefined;
      if (!r) continue;
      if (r.kind !== 'linear' || fixedLinearGroups.has(g)) {
        const te = textEntryByGroup.get(g);
        if (te) immutableTexts.push(te);
        for (const m of g.marks) segments(m, immutableLines);
      }
      continue;
    }
    if (g.standaloneFrame || g.role === 'note' || g.role === 'table' || g.role === 'datum' || g.role === 'weld' || g.role === 'balloon') {
      const te = textEntryByGroup.get(g);
      if (te) immutableTexts.push(te);
      if (g.role === 'weld' || g.role === 'balloon') for (const m of g.marks) segments(m, immutableLines);
    }
  }

  const data: ImmutablePreFilter = {
    viewGrid: new SegmentGrid(viewLines),
    immutableTexts,
    immutableTextIndex: new SpatialBoxIndex(immutableTexts),
    immutableLinesGrid: new SegmentGrid(immutableLines),
    otherViewQuads: new Map(),
    otherViewAreasMap: new Map(),
  };
  preFilterCache.set(sheet, { groupCount: groups.length, marksRefs: cache.marksRefs, marksLens: cache.marksLens, data });
  return data;
}

function getOtherViewQuads(pf: ImmutablePreFilter, ctx: IssueContext, view: DimView | PictorialViewId | undefined): readonly Quad[] {
  const key = view ?? '';
  let list = pf.otherViewQuads.get(key);
  if (!list) {
    const areas = otherViewAreas(ctx.layout, ctx.sheet, view);
    pf.otherViewAreasMap.set(key, areas);
    list = areas.map(([x0, y0, x1, y1]): Quad => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
    pf.otherViewQuads.set(key, list);
  }
  return list;
}

function candidatePassesPreFilter(
  ctx: IssueContext,
  pf: ImmutablePreFilter,
  id: string,
  view: ViewId,
  placement: NonNullable<ReturnType<typeof placementOf>>,
  r: Extract<Resolved, { ok: true; kind: 'linear' }>,
  place: XY,
  preset: ReturnType<typeof presetFor>,
  allowManualArrows: boolean,
  boxedRight: boolean,
  ownGroup: MarkGroup | undefined,
): boolean {
  const moved = { ...r, dim: { ...r.dim, place } } as Extract<Resolved, { ok: true; kind: 'linear' }>;
  const marks = dimensionMarks(placement, moved, preset, allowManualArrows);
  if (r.dim.basic) marks.push(...basicBox(marks));
  const [fx0, fy0, fx1, fy1] = ctx.layout.frame;
  const [tx0, ty0, tx1, ty1] = ctx.layout.title;
  const fixedMarks: Mark[] = [];
  const fixedLines: [XY, XY][] = [];
  const movingBoxes: Quad[] = [];
  const movingPolys: (readonly XY[])[] = [];
  let fixedX0 = Infinity, fixedY0 = Infinity, fixedX1 = -Infinity, fixedY1 = -Infinity;
  let boxX0 = Infinity, boxY0 = Infinity, boxX1 = -Infinity, boxY1 = -Infinity;
  let tip0: XY | undefined, tip1: XY | undefined;

  for (let i = 0; i < marks.length; i++) {
    const m = marks[i];
    if (m.kind === 'text') {
      const b = textBox(m);
      movingBoxes.push(b);
      movingPolys.push(b);
      for (let k = 0; k < 4; k++) {
        const pt = b[k];
        if (pt[0] < boxX0) boxX0 = pt[0]; if (pt[0] > boxX1) boxX1 = pt[0];
        if (pt[1] < boxY0) boxY0 = pt[1]; if (pt[1] > boxY1) boxY1 = pt[1];
      }
      continue;
    }
    if (m.kind === 'polyline' && m.role === 'frame') {
      movingPolys.push(linearMarkPolygon(m));
      for (const [x, y] of m.points) {
        if (x < boxX0) boxX0 = x; if (x > boxX1) boxX1 = x;
        if (y < boxY0) boxY0 = y; if (y > boxY1) boxY1 = y;
      }
      continue;
    }
    fixedMarks.push(m);
    if (m.kind === 'line') {
      fixedLines.push([m.a, m.b]);
      for (const pt of [m.a, m.b]) {
        const x = pt[0], y = pt[1];
        if (x < fx0 || x > fx1 || y < fy0 || y > fy1 || (x > tx0 && x < tx1 && y > ty0 && y < ty1)) return false;
        if (x < fixedX0) fixedX0 = x; if (x > fixedX1) fixedX1 = x;
        if (y < fixedY0) fixedY0 = y; if (y > fixedY1) fixedY1 = y;
      }
    } else if (m.kind === 'fill') {
      if (m.head) { if (!tip0) tip0 = m.head.tip; else tip1 = m.head.tip; }
      for (const [x, y] of m.points) {
        if (x < fx0 || x > fx1 || y < fy0 || y > fy1 || (x > tx0 && x < tx1 && y > ty0 && y < ty1)) return false;
        if (x < fixedX0) fixedX0 = x; if (x > fixedX1) fixedX1 = x;
        if (y < fixedY0) fixedY0 = y; if (y > fixedY1) fixedY1 = y;
      }
    }
  }

  const fixedPolys: (readonly XY[])[] = fixedMarks.map(linearMarkPolygon);
  if (boxedRight) {
    const right = ctx.layout.views.right;
    const pad = PENS.visible.width / 2;
    const areas = pf.otherViewAreasMap.get('right') ?? (() => { getOtherViewQuads(pf, ctx, 'right'); return pf.otherViewAreasMap.get('right')!; })();
    const areaQuads = areas.map(([x0, y0, x1, y1]): Quad => [[x0 - pad, y0 - pad], [x1 + pad, y0 - pad], [x1 + pad, y1 + pad], [x0 - pad, y1 + pad]]);
    for (let i = 0; i < fixedMarks.length; i++) {
      const m = fixedMarks[i], ink = fixedPolys[i];
      const ruler = m.kind === 'fill' || (m.kind === 'line' && m.role === 'dimension');
      if (ruler) for (let j = 0; j < ink.length; j++) if (ink[j][1] >= right.box[1] - pad) return false;
      for (let a = 0; a < areaQuads.length; a++) if (linearPolygonsOverlap(ink, areaQuads[a])) return false;
    }
  }

  // F3: fixed marks must not hit immutable texts on the sheet.
  if (Number.isFinite(fixedX0)) {
    const pad = PENS.visible.width / 2 + CLEAR + 1e-4;
    const hitsImmutableText = pf.immutableTextIndex.findHit(fixedX0, fixedY0, fixedX1, fixedY1, pad, idx => {
      const other = pf.immutableTexts[idx];
      if (other.group === ownGroup) return false;
      for (let b = 0; b < other.boxes.length; b++) {
        const box = other.boxes[b];
        for (let l = 0; l < fixedLines.length; l++) if (segmentHitsQuad(fixedLines[l][0], fixedLines[l][1], box)) return true;
        for (let f = 0; f < fixedPolys.length; f++) if (linearPolygonsOverlap(fixedPolys[f], box)) return true;
      }
      return false;
    });
    if (hitsImmutableText) return false;
  }

  // F4: if the candidate will NOT be moved by placeShortLinearText, test its text/frame boxes directly.
  if (!r.dim.basic && tip0 && tip1 && movingBoxes.length) {
    const span = sub(tip1, tip0), length = Math.hypot(span[0], span[1]);
    if (length >= 1e-8 && boxX0 >= fx0 - 1e-8 && boxY0 >= fy0 - 1e-8 && boxX1 <= fx1 + 1e-8 && boxY1 <= fy1 + 1e-8) {
      const axis: XY = [span[0] / length, span[1] / length], middle = add(tip0, span, 0.5), origin = dot2(middle, axis);
      const ax0 = boxX0 * axis[0], ax1 = boxX1 * axis[0], ay0 = boxY0 * axis[1], ay1 = boxY1 * axis[1];
      const along0 = Math.min(ax0, ax1) + Math.min(ay0, ay1), along1 = Math.max(ax0, ax1) + Math.max(ay0, ay1);
      const inside = length >= 2 * preset.arrowLength + 1, free = inside ? length / 2 - preset.arrowLength : length / 2;
      if (along0 >= origin - free && along1 <= origin + free) {
        let ownBlocked = false;
        for (let f = 0; f < fixedPolys.length && !ownBlocked; f++) {
          for (let mp = 0; mp < movingPolys.length; mp++) if (linearPolygonsOverlap(movingPolys[mp], fixedPolys[f])) { ownBlocked = true; break; }
        }
        if (!ownBlocked) {
          if (boxX0 < fx0 || boxX1 > fx1 || boxY0 < fy0 || boxY1 > fy1) return false;
          for (let b = 0; b < movingBoxes.length; b++) {
            const box = movingBoxes[b];
            for (let k = 0; k < 4; k++) {
              const x = box[k][0], y = box[k][1];
              if (x < fx0 || x > fx1 || y < fy0 || y > fy1 || (x > tx0 && x < tx1 && y > ty0 && y < ty1)) return false;
            }
            if (pf.viewGrid.hits(box) || pf.immutableLinesGrid.hits(box)) return false;
            const otherViews = getOtherViewQuads(pf, ctx, view);
            for (let ov = 0; ov < otherViews.length; ov++) if (quadsOverlap(box, otherViews[ov])) return false;
            const hitsText = pf.immutableTextIndex.findHit(boxX0, boxY0, boxX1, boxY1, CLEAR + 1e-4, idx => {
              const other = pf.immutableTexts[idx];
              if (other.group === ownGroup) return false;
              for (let ob = 0; ob < other.boxes.length; ob++) if (quadsOverlap(box, other.boxes[ob])) return true;
              return false;
            });
            if (hitsText) return false;
          }
        }
      }
    }
  }
  return true;
}

export function verifiedAutoLinearMove(ctx: IssueContext, id: string | undefined, view: DimView | PictorialViewId | undefined, evaluateIssues: IssueEvaluator): { fix?: DrawingFix } {
  if (!ctx.rebuild || !id || !view || ctx.settings.tables?.length || ctx.settings.standard !== undefined || ctx.settings.units !== undefined || ctx.settings.dual !== undefined || ctx.settings.precision !== undefined || ctx.settings.inchFraction !== undefined) return {};
  let r: Extract<Resolved, { ok: true; kind: 'linear' }> | undefined;
  for (const resolved of ctx.sheet.dimensions) if (resolved.ok && resolved.kind === 'linear' && resolved.dim.id === id && resolved.dim.view === view) { r = resolved; break; }
  if (!r || r.dim.auto !== true || r.dim.tol !== undefined || r.dim.count !== undefined || r.alt !== undefined || r.shownPrecision !== undefined || (view !== 'front' && view !== 'top' && view !== 'right')) return {};
  const boxedRight = r.dim.basic === true && r.dim.orient === 'horizontal' && view === 'right';
  if (r.dim.basic !== undefined && !boxedRight) return {};
  for (const frame of ctx.settings.frames ?? []) if (frame.dim === id) return {};
  const placement = placementOf(ctx.layout, ctx.sheet, view), projection = projectionOf(ctx.views, ctx.sheet, view);
  if (!placement || placement.hidden || !projection) return {};
  if (boxedRight && (ctx.settings.breaks?.length || r.dim.place[1] <= projection.min[1] || r.dim.place[1] >= projection.max[1] || !boxedRightRulerClash(ctx.sheet, id))) return {};
  const before = evaluateIssues({ ...ctx, rebuild: undefined }), score = fixScore(before);
  const [x0, y0, x1, y1] = ctx.layout.frame, places = candidates(r, placement.scale, projection, Math.hypot(x1 - x0, y1 - y0));
  const pf = getPreFilter(ctx), preset = presetFor(ctx.settings), allowManualArrows = ctx.settings.scope?.kind !== 'assembly';
  const ownGroup = getSheetCache(ctx.sheet).dimGroups.get(`${view}\0${id}`);
  let tries = 0;
  for (let k = 0; k < places.length && tries < AUTO_LINEAR_MOVE_TRIES; k++) {
    const place = places[k], dimensions: DrawingDimension[] = [];
    if (boxedRight && place[1] <= projection.max[1]) continue;
    const [sx, sy] = toSheet(placement, place);
    if (sx < x0 || sx > x1 || sy < y0 || sy > y1) continue;
    tries++;
    if (!candidatePassesPreFilter(ctx, pf, id, view, placement, r, place, preset, allowManualArrows, boxedRight, ownGroup)) continue;
    for (const dim of ctx.settings.dimensions) dimensions.push(dim.id === id ? { ...dim, place } : dim);
    const rebuilt = ctx.rebuild({ ...ctx.settings, dimensions }), verification = { ...rebuilt, rebuild: undefined };
    let moved: Resolved | undefined;
    for (const resolved of rebuilt.sheet.dimensions) if (resolved.dim.id === id && resolved.dim.view === view) { moved = resolved; break; }
    if (boxedRight && !boxedRightRulerClear(rebuilt, id)) continue;
    if (!moved?.ok || moved.kind !== 'linear' || moved.value !== r.value || linearPayloadGeometryClash(verification, id, view) || !rulerClearOfOtherText(rebuilt.sheet, id, view)) continue;
    const after = evaluateIssues(verification);
    if (!betterScore(fixScore(after), score) || !issuesNotAdded(before, after)) continue;
    let targetError = false;
    for (const issue of after) if (issue.severity === 'error' && issue.dims?.includes(id)) { targetError = true; break; }
    if (!targetError) return { fix: { kind: 'move', dim: id, place } };
  }
  return {};
}

export function sectionFor(ctx: IssueContext, dim: Extract<DrawingDimension, { kind: 'linear' }>): { text: string; fix?: DrawingFix } | null {
  const faces = [dim.a.edge, dim.b.edge].flatMap(e => e.split('|')).map(f => f.replace(/~sil\d*$/, '').replace(/(#\d+)+$/, ''));
  let point: readonly number[] | null = null, axis: readonly number[] | null = null, own = '';
  for (const f of faces) {
    const seat = /^(.+)\.keyseat(\d+)$/.exec(f), way = /^(.+)\.keyway$/.exec(f);
    if (seat) {
      const e = ctx.elements?.find(x => x.id === seat[1] && x.element.kind === 'shaft'), ks = e?.element.kind === 'shaft' ? e.element.report.keyseats.find(k => k.index === Number(seat[2])) : undefined;
      if (!ks) continue;
      const stepFace = `${seat[1]}.seat${ks.step}`, round = roundEdgeOf(ctx.views, stepFace);
      if (round) { point = round.center; axis = round.normal; own = f; break; }
    }
    if (way) {
      const e = ctx.elements?.find(x => x.id === way[1] && x.element.kind === 'keyway');
      if (e?.element.kind === 'keyway') { point = e.element.report.axisPoint; axis = e.element.report.axis; own = f; break; }
    }
  }
  if (!point || !axis) return null;
  const n = Math.hypot(axis[0], axis[1], axis[2]), u = axis.map(x => x / n), k = u.findIndex(x => Math.abs(Math.abs(x) - 1) < 1e-9);
  if (k < 0) return alignedSectionFor(ctx, point, u, own);
  let lo = Infinity, hi = -Infinity;
  for (const id of ['front', 'top', 'right'] as const) for (const e of ctx.views[id].edges) if (e.ends && e.name.split('|').some(f => f.replace(/~sil\d*$/, '').replace(/(#\d+)+$/, '') === own)) for (const p of e.ends) { const t = (p[0] - point[0]) * u[0] + (p[1] - point[1]) * u[1] + (p[2] - point[2]) * u[2]; lo = Math.min(lo, t); hi = Math.max(hi, t); }
  if (!(lo <= hi)) return null;
  const mid = point[k] + u[k] * (lo + hi) / 2, view = SECTION_VIEWS.find(v => sectionDepth(v, ctx.settings.orientation).k === k)!, depth = sectionDepth(view, ctx.settings.orientation);
  const at = Math.round(depth.sign * mid * 1e6) / 1e6 + 0, list = sectionsOf(ctx.settings), there = list.find(x => x.view === view && Math.abs(x.at - at) < 1e-6);
  const axisName = 'XYZ'[k];
  if (there) return { text: `section ${there.id}–${there.id} through it shows it: Auto-dimension puts it there.`, fix: { kind: 'auto-dimension' } };
  const id = view === 'front' && !list.some(x => x.id === 'A') && !sectionLettersForFix(ctx.settings).has('A') ? 'A' : nextSectionId([{ id: 'A', view: 'front', at: 0 }, ...list], sectionLettersForFix(ctx.settings));
  return { text: `section ${id}–${id}, square to its axis (${axisName}) through its middle (${axisName} ${fmtMM(mid)}), would show it — the fix adds it.`, fix: { kind: 'add-section', id, view, at } };
}

function alignedSectionFor(ctx: IssueContext, point: readonly number[], u: readonly number[], own: string): { text: string; fix?: DrawingFix } | null {
  let lo = Infinity, hi = -Infinity;
  for (const id of ['front', 'top', 'right'] as const) for (const e of ctx.views[id].edges) if (e.ends && e.name.split('|').some(f => f.replace(/~sil\d*$/, '').replace(/(#\d+)+$/, '') === own)) for (const p of e.ends) { const t = (p[0] - point[0]) * u[0] + (p[1] - point[1]) * u[1] + (p[2] - point[2]) * u[2]; lo = Math.min(lo, t); hi = Math.max(hi, t); }
  if (!(lo <= hi)) return null;
  const view = SECTION_VIEWS.reduce((best, v) => Math.abs(dotOf(sectionDepth(v, ctx.settings.orientation).d, u)) > Math.abs(dotOf(sectionDepth(best, ctx.settings.orientation).d, u)) ? v : best, SECTION_VIEWS[0]);
  const side = dotOf(sectionDepth(view, ctx.settings.orientation).d, u) < 0 ? -1 : 1, r6 = (x: number) => Math.round(x * 1e6) / 1e6 + 0;
  const dir: [number, number, number] = [r6(side * u[0]), r6(side * u[1]), r6(side * u[2])], mid = (lo + hi) / 2;
  const n = Math.hypot(dir[0], dir[1], dir[2]), at = r6(((point[0] + u[0] * mid) * dir[0] + (point[1] + u[1] * mid) * dir[1] + (point[2] + u[2] * mid) * dir[2]) / n);
  const list = sectionsOf(ctx.settings), there = list.find(x => x.dir && Math.abs(dotOf(x.dir, dir) / (Math.hypot(...x.dir) * n) - 1) < 1e-9 && Math.abs(x.at - at) < 1e-6);
  if (there) return { text: `aligned section ${there.id}–${there.id} through it shows it: Auto-dimension puts it there.`, fix: { kind: 'auto-dimension' } };
  const id = nextSectionId([{ id: 'A', view: 'front', at: 0 }, ...list], sectionLettersForFix(ctx.settings));
  return { text: `its axis runs along none of X, Y and Z: an aligned section ${id}–${id}, square to its axis through its middle, would show it — the fix adds it.`, fix: { kind: 'add-section', id, view, at, dir } };
}

function sectionLettersForFix(s: DrawingSettings): Set<string> {
  return new Set([...(s.sheetContext?.sectionLetters ?? []), ...(s.details ?? []).map(d => d.id), ...reservedSectionLetters(s)]);
}

const dotOf = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function roundEdgeOf(views: DrawingViews, face: string): { center: readonly number[]; normal: readonly number[] } | null {
  for (const id of ['front', 'top', 'right'] as const) for (const e of views[id].edges) if (e.circle && e.name.split('|').some(f => { const g = f.replace(/~sil\d*$/, '').replace(/(#\d+)+$/, ''); return g === face || g.startsWith(`${face}.`); })) return { center: e.circle.center, normal: e.circle.normal };
  return null;
}

export function pickMover(a: Placed, b: Placed, settings: DrawingSettings): Placed {
  const rank = (p: Placed) => p.owner.kind === 'dimension' ? (settings.dimensions.find(d => d.id === p.owner.id)?.auto ? 0 : 1) : p.owner.kind === 'note' || p.owner.kind === 'table' ? 2 : p.owner.kind === 'datum' ? 3 : p.owner.kind === 'weld' ? 5 : 4;
  const ra = rank(a), rb = rank(b);
  return ra < rb ? a : rb < ra ? b : b;
}

const tried = new WeakMap<IssueContext, Map<string, DrawingFix | undefined>>();
function tableElsewhere(ctx: IssueContext, table: string, evaluateIssues: IssueEvaluator): DrawingFix | undefined {
  if (!ctx.rebuild) return undefined;
  let seen = tried.get(ctx); if (!seen) tried.set(ctx, seen = new Map());
  if (seen.has(table)) return seen.get(table);
  const f = searchElsewhere(ctx, table, evaluateIssues); seen.set(table, f); return f;
}

function searchElsewhere(ctx: IssueContext, table: string, evaluateIssues: IssueEvaluator): DrawingFix | undefined {
  if (!ctx.rebuild) return undefined;
  const tries: DrawingFix[] = [];
  if (ctx.settings.sheet === 'A4') tries.push({ kind: 'scale', sheet: 'A3', scale: ctx.layout.scale }, { kind: 'scale', sheet: 'A3' });
  for (const s of SCALES) if (s < ctx.layout.scale) tries.push({ kind: 'scale', scale: s });
  for (const f of tries) {
    const next = ctx.rebuild(applyFix(ctx, f));
    if (next.layout.fits && !evaluateIssues({ ...next, rebuild: undefined }).some(x => TABLE_CLASH.has(x.code) && x.tables?.includes(table))) return f;
  }
  return undefined;
}

export function fixFor(ctx: IssueContext, p: Placed, placed: readonly Placed[], viewGrid: SegmentGrid, evaluateIssues: IssueEvaluator): { fix?: DrawingFix } {
  if (p.owner.kind === 'frame' || p.owner.kind === 'label' || p.owner.kind === 'datum' || p.owner.kind === 'weld' || p.owner.kind === 'balloon') return {};
  if (p.owner.kind === 'table') {
    const at = tableRoom(ctx.layout, ctx.sheet, p.owner.id!);
    if (at) return { fix: { kind: 'move-table', table: p.owner.id!, at } };
    const other = tableElsewhere(ctx, p.owner.id!, evaluateIssues);
    return other ? { fix: other } : {};
  }
  const [fx0, fy0, fx1, fy1] = ctx.layout.frame, [tx0, ty0, tx1, ty1] = ctx.layout.title;
  const others = placed.filter(q => !same(q.owner, p.owner));
  const otherBoxes: { box: Quad; x0: number; y0: number; x1: number; y1: number }[] = [];
  const otherLines: [XY, XY][] = [];
  for (const q of others) {
    for (const b of q.boxes) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < 4; i++) { const pt = b[i]; if (pt[0] < x0) x0 = pt[0]; if (pt[0] > x1) x1 = pt[0]; if (pt[1] < y0) y0 = pt[1]; if (pt[1] > y1) y1 = pt[1]; }
      otherBoxes.push({ box: b, x0, y0, x1, y1 });
    }
    if (q.owner.kind === 'dimension' || q.owner.kind === 'weld' || q.owner.kind === 'balloon') {
      for (const l of q.lines) otherLines.push(l);
    }
  }
  const boxIndex = new SpatialBoxIndex(otherBoxes);
  const lineGrid = new SegmentGrid(otherLines);
  const viewQuads = otherViewAreas(ctx.layout, ctx.sheet, p.owner.view).map(([x0, y0, x1, y1]): Quad => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  const clear = (q: Placed) => {
    for (const pt of q.points) {
      const x = pt[0], y = pt[1];
      if (x < fx0 || x > fx1 || y < fy0 || y > fy1 || (x > tx0 && x < tx1 && y > ty0 && y < ty1)) return false;
    }
    for (const b of q.boxes) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < 4; i++) { const pt = b[i]; if (pt[0] < x0) x0 = pt[0]; if (pt[0] > x1) x1 = pt[0]; if (pt[1] < y0) y0 = pt[1]; if (pt[1] > y1) y1 = pt[1]; }
      if (boxIndex.findHit(x0, y0, x1, y1, CLEAR + 1e-4, idx => quadsOverlap(b, otherBoxes[idx].box))) return false;
      if (viewGrid.hits(b) || lineGrid.hits(b)) return false;
      for (let v = 0; v < viewQuads.length; v++) if (quadsOverlap(b, viewQuads[v])) return false;
    }
    if (q.owner.kind === 'dimension') {
      for (const [s, t] of q.lines) {
        const lx0 = s[0] < t[0] ? s[0] : t[0], lx1 = s[0] > t[0] ? s[0] : t[0];
        const ly0 = s[1] < t[1] ? s[1] : t[1], ly1 = s[1] > t[1] ? s[1] : t[1];
        if (boxIndex.findHit(lx0, ly0, lx1, ly1, CLEAR + 1e-4, idx => segmentHitsQuad(s, t, otherBoxes[idx].box))) return false;
      }
    }
    return true;
  };
  if (p.owner.kind === 'note') {
    const n = ctx.settings.notes?.find(x => x.id === p.owner.id); if (!n) return {};
    for (let k = 1; k <= MOVE_ROWS; k++) for (const [dx, dy] of [[0, ROW * k], [0, -ROW * k], [ROW * k, 0], [-ROW * k, 0]]) {
      const shifted: Placed = { ...p, boxes: p.boxes.map(b => b.map(([x, y]) => [x + dx, y + dy]) as Quad), points: p.points.map(([x, y]) => [x + dx, y + dy] as XY) };
      if (clear(shifted)) return { fix: { kind: 'move-note', note: n.id, at: [n.at[0] + dx, n.at[1] + dy] } };
    }
    return {};
  }
  const r = ctx.sheet.dimensions.find((d): d is Extract<Resolved, { ok: true }> => d.ok && d.dim.id === p.owner.id);
  if (!r) return {};
  const v = placementOf(ctx.layout, ctx.sheet, r.dim.view), pr = projectionOf(ctx.views, ctx.sheet, r.dim.view);
  if (!v || !pr) return {};
  const preset = presetFor(ctx.settings);
  const frame = ctx.settings.frames?.find(f => f.dim === r.dim.id);
  for (const place of candidates(r, v.scale, pr, Math.hypot(fx1 - fx0, fy1 - fy0))) {
    const moved = { ...r, dim: { ...r.dim, place } } as Extract<Resolved, { ok: true }>;
    const marks = dimensionMarks(v, moved, preset); if (r.dim.basic) marks.push(...basicBox(marks));
    const main = frame ? marks.find((m): m is Extract<Mark, { kind: 'text' }> => m.kind === 'text') : undefined;
    if (frame && main) marks.push(...frameMarks(main, frame, preset));
    if (clear(placedOf({ role: 'dimension', id: r.dim.id, view: r.dim.view, marks }))) return { fix: { kind: 'move', dim: r.dim.id, place } };
  }
  return {};
}

const sheetClear = new WeakMap<Sheet, { grid: SegmentGrid; boxes: Quad[] }>();
export function marksClear(ctx: IssueContext, marks: Mark[], view: ViewId): boolean {
  let held = sheetClear.get(ctx.sheet);
  if (!held) {
    const placed = ctx.sheet.groups.filter(g => g.role === 'dimension' || g.role === 'note' || g.role === 'label' || g.role === 'datum' || g.role === 'control').map(placedOf);
    const lines: [XY, XY][] = [];
    for (const g of ctx.sheet.groups) if (g.role === 'view' || g.role === 'section' || g.role === 'detail' || g.role === 'dimension' || g.role === 'control' || g.role === 'datum') for (const m of g.marks) segments(m, lines);
    held = { grid: new SegmentGrid(lines), boxes: placed.flatMap(q => q.boxes) }; sheetClear.set(ctx.sheet, held);
  }
  const { grid, boxes } = held, me = placedOf({ role: 'datum', view, marks });
  const [fx0, fy0, fx1, fy1] = ctx.layout.frame, [tx0, ty0, tx1, ty1] = ctx.layout.title;
  const shapes: Quad[] = [...me.boxes, ...marks.filter((m): m is Extract<Mark, { kind: 'polyline' }> => m.kind === 'polyline').map(m => [m.points[0], m.points[1], m.points[2], m.points[3]] as Quad)];
  return shapes.every(b => !boxes.some(o => quadsOverlap(b, o)) && !grid.hits(b) && !onOtherView(ctx.layout, ctx.sheet, b, view))
    && me.lines.every(([p, q]) => !boxes.some(b => segmentHitsQuad(p, q, b)) && !grid.crosses(p, q))
    && me.points.every(([x, y]) => x >= fx0 && x <= fx1 && y >= fy0 && y <= fy1 && !(x > tx0 && x < tx1 && y > ty0 && y < ty1));
}

function candidates(r: Extract<Resolved, { ok: true }>, scale: number, pr: BrepProjection, maxReach: number): XY[] {
  const p = r.dim.place, out: XY[] = [];
  if (r.kind === 'linear') {
    const o = r.dim.orient, d: XY = o === 'horizontal' ? [1, 0] : o === 'vertical' ? [0, 1] : unit([r.b[0] - r.a[0], r.b[1] - r.a[1]]), n: XY = [-d[1], d[0]];
    const side = Math.sign((p[0] - r.a[0]) * n[0] + (p[1] - r.a[1]) * n[1]) || 1;
    for (let k = 1; k <= MOVE_ROWS; k++) for (const sg of [side, -side]) out.push([p[0] + sg * n[0] * ROW * k / scale, p[1] + sg * n[1] * ROW * k / scale]);
    const corners: XY[] = [[pr.min[0], pr.min[1]], [pr.max[0], pr.min[1]], [pr.max[0], pr.max[1]], [pr.min[0], pr.max[1]]];
    const along = corners.map(c => c[0] * n[0] + c[1] * n[1]), hi = Math.max(...along), lo = Math.min(...along);
    const mid: XY = [(r.a[0] + r.b[0]) / 2, (r.a[1] + r.b[1]) / 2], at = mid[0] * n[0] + mid[1] * n[1];
    for (let k = 0; k <= MOVE_ROWS + 2; k++) for (const [edge, sg] of [[hi, 1], [lo, -1]] as const) {
      const t = edge + sg * (10 + ROW * k) / scale - at;
      out.push([mid[0] + n[0] * t, mid[1] + n[1] * t]);
    }
    for (let mm = 2; mm <= maxReach; mm += 2) for (const sg of [side, -side]) {
      if (mm <= ROW * MOVE_ROWS && mm % ROW === 0) continue;
      out.push([p[0] + sg * n[0] * mm / scale, p[1] + sg * n[1] * mm / scale]);
    }
    return out;
  }
  if (r.kind === 'angle') { for (let k = 1; k <= MOVE_ROWS; k++) out.push([r.vertex[0] + (p[0] - r.vertex[0]) * (1 + 0.25 * k), r.vertex[1] + (p[1] - r.vertex[1]) * (1 + 0.25 * k)]); return out; }
  if (r.kind === 'chamfer') {
    const c = r.midpoint, d0 = Math.atan2(p[1] - c[1], p[0] - c[0]), reach = Math.max(Math.hypot(p[0] - c[0], p[1] - c[1]), 6 / scale);
    for (let k = 0; k <= MOVE_ROWS; k++) for (let e = 0; e < 8; e++) {
      if (k === 0 && e === 0) continue;
      const a = d0 + (e % 2 ? 1 : -1) * Math.ceil(e / 2) * Math.PI / 4, l = reach + k * ROW / scale;
      out.push([c[0] + Math.cos(a) * l, c[1] + Math.sin(a) * l]);
    }
    return out;
  }
  if (r.kind === 'arc-length') {
    const reach = Math.hypot(p[0] - r.center[0], p[1] - r.center[1]), dir: XY = [Math.cos(r.midAngle), Math.sin(r.midAngle)];
    for (let k = 1; k <= MOVE_ROWS; k++) { const l = reach + k * ROW / scale; out.push([r.center[0] + dir[0] * l, r.center[1] + dir[1] * l]); }
    return out;
  }
  if (r.kind === 'circle-separation') {
    const dir = unit([r.pointB[0] - r.pointA[0], r.pointB[1] - r.pointA[1]]), n: XY = [-dir[1], dir[0]];
    const side = (p[0] - r.pointA[0]) * n[0] + (p[1] - r.pointA[1]) * n[1] >= 0 ? 1 : -1;
    for (let k = 1; k <= MOVE_ROWS; k++) for (const s of [side, -side]) out.push([p[0] + n[0] * s * k * ROW / scale, p[1] + n[1] * s * k * ROW / scale]);
    return out;
  }
  if (r.kind === 'cylinder-diameter') {
    const c = r.axisPoint, d0 = Math.atan2(p[1] - c[1], p[0] - c[0]), reach = Math.max(Math.hypot(p[0] - c[0], p[1] - c[1]), r.radius + 6 / scale);
    for (let k = 0; k <= MOVE_ROWS; k++) for (let e = 0; e < 8; e++) {
      if (k === 0 && e === 0) continue;
      const a = d0 + (e % 2 ? 1 : -1) * Math.ceil(e / 2) * Math.PI / 4, l = reach + k * ROW / scale;
      out.push([c[0] + Math.cos(a) * l, c[1] + Math.sin(a) * l]);
    }
    return out;
  }
  const c = r.center, d0 = Math.atan2(p[1] - c[1], p[0] - c[0]), reach = Math.hypot(p[0] - c[0], p[1] - c[1]);
  for (let k = 0; k <= MOVE_ROWS; k++) for (let e = 0; e < 8; e++) {
    if (k === 0 && e === 0) continue;
    const a = d0 + (e % 2 ? 1 : -1) * Math.ceil(e / 2) * Math.PI / 4, l = reach + k * ROW / scale;
    out.push([c[0] + Math.cos(a) * l, c[1] + Math.sin(a) * l]);
  }
  return out;
}

export function applyFix(ctx: IssueContext, fix: DrawingFix): DrawingSettings {
  const s = ctx.settings;
  switch (fix.kind) {
    case 'remove': return { ...s, dimensions: s.dimensions.filter(d => d.id !== fix.dim), ...(s.frames?.some(f => f.dim === fix.dim) ? { frames: s.frames.filter(f => f.dim !== fix.dim) } : {}) };
    case 'remove-arc-centerline': { const kept = (s.arcCenterlines ?? []).filter(ac => ac.id !== fix.id), rest = { ...s }; delete rest.arcCenterlines; return kept.length ? { ...rest, arcCenterlines: kept } : rest; }
    case 'remove-center-mark-group': { const kept = (s.centerMarkGroups ?? []).filter(g => g.id !== fix.id), rest = { ...s }; delete rest.centerMarkGroups; return kept.length ? { ...rest, centerMarkGroups: kept } : rest; }
    case 'remove-bisector-centerline': { const kept = (s.bisectorCenterlines ?? []).filter(cl => cl.id !== fix.id), rest = { ...s }; delete rest.bisectorCenterlines; return kept.length ? { ...rest, bisectorCenterlines: kept } : rest; }
    case 'remove-virtual-sharp': { const kept = (s.virtualSharps ?? []).filter(vs => vs.id !== fix.id), rest = { ...s }; delete rest.virtualSharps; return kept.length ? { ...rest, virtualSharps: kept } : rest; }
    case 'remove-center-of-mass': { const kept = (s.centerOfMass ?? []).filter(cm => cm.id !== fix.id), rest = { ...s }; delete rest.centerOfMass; return kept.length ? { ...rest, centerOfMass: kept } : rest; }
    case 'remove-ordinate-group': { const kept = (s.ordinateGroups ?? []).filter(og => og.id !== fix.id), rest = { ...s }; delete rest.ordinateGroups; return kept.length ? { ...rest, ordinateGroups: kept } : rest; }
    case 'remove-ordinate-member': {
      const next = (s.ordinateGroups ?? []).map(og => og.id === fix.groupId ? { ...og, members: og.members.filter(m => m.id !== fix.memberId) } : og);
      return next.length ? { ...s, ordinateGroups: next } : s;
    }
    case 'remove-baseline-group': { const kept = (s.baselineGroups ?? []).filter(bg => bg.id !== fix.id), rest = { ...s }; delete rest.baselineGroups; return kept.length ? { ...rest, baselineGroups: kept } : rest; }
    case 'remove-baseline-member': {
      const next = (s.baselineGroups ?? []).map(bg => bg.id === fix.groupId ? { ...bg, members: bg.members.filter(m => m.id !== fix.memberId) } : bg);
      return next.length ? { ...s, baselineGroups: next } : s;
    }
    case 'remove-hole-table': { const kept = (s.holeTables ?? []).filter(ht => ht.id !== fix.id), rest = { ...s }; delete rest.holeTables; return kept.length ? { ...rest, holeTables: kept } : rest; }
    case 'remove-hole-table-member': {
      const next = (s.holeTables ?? []).map(ht => ht.id === fix.tableId ? { ...ht, members: ht.members.filter(m => m.id !== fix.memberId) } : ht).filter(ht => ht.members.length > 0);
      const rest = { ...s }; delete rest.holeTables;
      return next.length ? { ...rest, holeTables: next } : rest;
    }
    case 'remove-revision-marker': { const kept = (s.revisionMarkers ?? []).filter(rm => rm.id !== fix.id), rest = { ...s }; delete rest.revisionMarkers; return kept.length ? { ...rest, revisionMarkers: kept } : rest; }
    case 'remove-inspection-item': { const kept = (s.inspectionItems ?? []).filter(ii => ii.id !== fix.id), rest = { ...s }; delete rest.inspectionItems; return kept.length ? { ...rest, inspectionItems: kept } : rest; }
    case 'remove-edge-condition': { const kept = (s.edgeConditions ?? []).filter(ec => ec.id !== fix.id), rest = { ...s }; delete rest.edgeConditions; return kept.length ? { ...rest, edgeConditions: kept } : rest; }
    case 'remove-detail': { const kept = (s.details ?? []).filter(d => d.id !== fix.detail), rest: DrawingSettings = { ...s, dimensions: s.dimensions.filter(d => d.view !== `detail:${fix.detail}`) }; delete rest.details; return kept.length ? { ...rest, details: kept } : rest; }
    case 'remove-break': { const kept = (s.breaks ?? []).filter((_, k) => k !== fix.index), rest = { ...s }; delete rest.breaks; return kept.length ? { ...rest, breaks: kept } : rest; }
    case 'remove-datum': return { ...s, datums: (s.datums ?? []).filter(d => d.id !== fix.datum) };
    case 'add-section': {
      const list = sectionsOf(s); if (list.some(x => x.id === fix.id)) return s;
      const held = sectionLettersForFix(s);
      const id = held.has(fix.id) ? nextSectionId(list, [...held, ...(fix.id === 'A' ? [] : ['A'])]) : fix.id;
      return withSections(s, [...list, { id, view: fix.view, at: fix.at, ...(fix.dir ? { dir: fix.dir } : {}) }]);
    }
    case 'remove-frame': return { ...s, frames: (s.frames ?? []).filter(f => f.id !== fix.frame) };
    case 'move': return { ...s, dimensions: s.dimensions.map(d => d.id === fix.dim ? { ...d, place: fix.place } : d) };
    case 'move-note': return { ...s, notes: (s.notes ?? []).map(n => n.id === fix.note ? { ...n, at: fix.at } : n) };
    case 'move-table': return { ...s, tables: (s.tables ?? []).map(x => (x.id === fix.table ? { ...x, at: fix.at, corner: 'top-left' as const } : x)) };
    case 'accept': return { ...s, dimensions: s.dimensions.map(d => d.id === fix.dim ? accepted(d) : d) };
    case 'scale': { const { scale: _drop, ...rest } = s; void _drop; return { ...rest, ...(fix.scale !== undefined && SCALES.includes(fix.scale) ? { scale: fix.scale } : {}), ...(fix.sheet ? { sheet: fix.sheet } : {}) }; }
    case 'auto-dimension': return { ...s, dimensions: autoDimensions(ctx.views, ctx.layout, s, ctx.callout, ctx.elements ?? [], ctx.sections, ctx.locationOwner).dimensions };
    case 'show-view': { if (!s.views || s.views.includes(fix.view)) return s; const views = [...s.views, fix.view]; return { ...s, views: ALL_VIEW_IDS.filter(v => views.includes(v)) }; }
  }
}

function accepted(d: DrawingDimension): DrawingDimension {
  const clean = <T extends { was?: string }>(x: T): T => { const { was: _w, ...rest } = x; void _w; return rest as T; };
  const point = (p: DimPoint): DimPoint => ({ ...clean(p), ...(p.ring ? { ring: p.ring.map(clean) } : {}), ...(p.second ? { second: clean(p.second) } : {}) });
  if (d.kind === 'pcd') return { ...d, ring: d.ring.map(clean) };
  if (d.kind === 'linear') return { ...d, a: point(d.a), b: point(d.b) };
  if (d.kind === 'angle') { const { was: _a, ...a } = d.a, { was: _b, ...b } = d.b; void _a; void _b; return { ...d, a, b }; }
  if (d.kind === 'arc-length') { const { was: _a, ...arc } = d.arc; void _a; return { ...d, arc }; }
  if (d.kind === 'chamfer') { const { was: _c, ...chamfer } = d.chamfer, { was: _a, ...adjacent } = d.adjacent; void _c; void _a; return { ...d, chamfer, adjacent }; }
  if (d.kind === 'radial-thickness' || d.kind === 'circle-separation') { const { was: _f, ...first } = d.first, { was: _s, ...second } = d.second; void _f; void _s; return { ...d, first, second }; }
  if (d.kind === 'cylinder-diameter') { const { was: _c, ...cylinder } = d.cylinder; void _c; return { ...d, cylinder }; }
  const { was: _w, ...rest } = d; void _w; return rest as DrawingDimension;
}
