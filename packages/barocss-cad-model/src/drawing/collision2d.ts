// 2D SAT collision primitives, spatial SegmentGrid, annotation bounds, and drawing-issue schema types.
import type { FastenerSizes } from '../doc/rowTypes';
import type { DrawingCallout } from './callout';
import type { DatumTargetFailureCode } from './datumTargets';
import type { PartElement } from './elementCallouts';
import type { NoteTargetFailureCode } from './noteTargets';
import type { buildSheet } from './sheet';
import { PENS, type Mark, type MarkGroup, type Sheet, type SheetSection } from './sheetTypes';
import { textCorners } from './text';
import {
  ALL_VIEW_IDS, baseViewOf, detailLetter, isDetailRef, isSectionRef, isViewId, sectionLetter, VIEW_IDS,
  type DimPoint, type DimView, type DrawingDimension, type DrawingSettings, type DrawingViews,
  type PictorialViewId, type SectionViewId, type SheetViewId, type ViewId, type XY,
} from './types';
import type { SheetLayout } from './views';

export const DRAWING_ISSUES_VERSION = 'cad-studio-drawing-issues-v1';

export type DrawingIssueCode = 'SHEET_SET' | 'UNIT_PRECISION' | 'FORESHORTEN_INVALID' | 'LINEAR_ARROWS_CROWDED' | 'CROSSING_BREAK_CONFLICT' | 'CROSSING_BREAK_INACTIVE' | 'EXTENSION_JOG_INVALID' | 'DIM_ON_HIDDEN' | 'ARC_CENTERLINE_LOST' | 'CENTER_MARK_GROUP_LOST' | 'BISECTOR_CENTERLINE_LOST' | 'VIRTUAL_SHARP_LOST' | 'CENTER_OF_MASS_LOST' | 'ORDINATE_ORIGIN_LOST' | 'ORDINATE_MEMBER_LOST' | 'BASELINE_ORIGIN_LOST' | 'BASELINE_MEMBER_LOST' | 'HOLE_TABLE_ORIGIN_LOST' | 'HOLE_TABLE_MEMBER_LOST' | 'REVISION_MARKER_ORPHAN' | 'REVISION_MARKER_OFF_SHEET' | 'INSPECTION_ITEM_LOST' | 'INSPECTION_ITEM_STALE' | 'INSPECTION_NUMBER_REUSED' | 'EDGE_CONDITION_LOST' | 'EDGE_CONDITION_AMBIGUOUS' | 'DATUM_LOST' | 'FRAME_LOST' | 'FRAME_VIEW_MISSING' | 'DATUM_UNDEFINED' | 'FRAME_RULE' | 'DATUM_TWICE' | 'VIEW_NEEDED' | 'DIMENSION_LOST' | 'TEXT_OVERLAP' | 'TEXT_OVER_LINES' | 'OFF_SHEET' | 'VIEWS_DONT_FIT' | 'DUPLICATE' | 'REMATCHED' | 'HOLE_SIZE_MISSING' | 'HOLE_NOT_LOCATED' | 'STEP_NOT_LOCATED' | 'OVERALL_MISSING' | 'TABLE_SOURCE' | 'WELD_NOT_SHOWN' | 'BALLOON_NOT_CLEAR' | 'BALLOON_NO_EDGE' | 'FIT_ROW_MISSING' | 'FOLLOWED_CHANGED' | 'DETAIL_PARENT_MISSING' | 'DETAIL_EMPTY' | 'DETAIL_NO_ROOM' | 'BREAK_NO_VIEW' | 'SECTION_NO_ROOM' | 'SECTION_NO_VIEW' | 'DATUM_TARGET_OUTSIDE' | DatumTargetFailureCode | NoteTargetFailureCode;

export type DrawingFix =
  | { kind: 'remove'; dim: string }
  | { kind: 'remove-arc-centerline'; id: string }
  | { kind: 'remove-center-mark-group'; id: string }
  | { kind: 'remove-bisector-centerline'; id: string }
  | { kind: 'remove-virtual-sharp'; id: string }
  | { kind: 'remove-center-of-mass'; id: string }
  | { kind: 'remove-ordinate-group'; id: string }
  | { kind: 'remove-ordinate-member'; groupId: string; memberId: string }
  | { kind: 'remove-baseline-group'; id: string }
  | { kind: 'remove-baseline-member'; groupId: string; memberId: string }
  | { kind: 'remove-hole-table'; id: string }
  | { kind: 'remove-hole-table-member'; tableId: string; memberId: string }
  | { kind: 'remove-revision-marker'; id: string }
  | { kind: 'remove-inspection-item'; id: string }
  | { kind: 'remove-edge-condition'; id: string }
  | { kind: 'move'; dim: string; place: XY }
  | { kind: 'move-note'; note: string; at: XY }
  | { kind: 'move-table'; table: string; at: XY }
  | { kind: 'accept'; dim: string }
  | { kind: 'scale'; scale?: number; sheet?: 'A3' }
  | { kind: 'auto-dimension' }
  | { kind: 'show-view'; view: SheetViewId }
  | { kind: 'remove-datum'; datum: string }
  | { kind: 'remove-frame'; frame: string }
  | { kind: 'remove-detail'; detail: string }
  | { kind: 'remove-break'; index: number }
  | { kind: 'add-section'; id: string; view: SectionViewId; at: number; dir?: [number, number, number] };

export interface DrawingIssue {
  code: DrawingIssueCode;
  severity: 'error' | 'warning';
  message: string;
  dims?: string[];
  notes?: string[];
  tables?: string[];
  datumTargets?: string[];
  frames?: string[];
  welds?: string[];
  view?: DimView | PictorialViewId;
  at?: XY;
  fix?: DrawingFix;
}

export interface IssueContext {
  views: DrawingViews;
  layout: SheetLayout;
  settings: DrawingSettings;
  sheet: Sheet;
  callout: DrawingCallout;
  locationOwner?: (edge: string) => string | null;
  fastenerSizes?: FastenerSizes;
  sections?: readonly SheetSection[];
  elements?: readonly PartElement[];
  fitMiss?: (edge: string, diameter: number) => string | null;
  followedChanged?: readonly string[];
  rebuild?: (settings: DrawingSettings) => IssueContext;
}

export interface SheetInputs {
  views: DrawingViews;
  settings: DrawingSettings;
  fastenerSizes?: FastenerSizes;
  elements?: readonly PartElement[];
  callout: DrawingCallout;
  locationOwner?: (edge: string) => string | null;
  fitMiss?: (edge: string, diameter: number) => string | null;
  followedChanged?: readonly string[];
  meta: Omit<Parameters<typeof buildSheet>[3], 'callout'>;
  sections?: readonly SheetSection[];
}

export const SAME = 1e-6;
export const CLEAR = 0.2;
export const MOVE_ROWS = 6;
export const ROW = 8;
export const ORTHO: readonly ViewId[] = ['top', 'front', 'right'];
export const TABLE_CLASH = new Set<DrawingIssueCode>(['TEXT_OVERLAP', 'TEXT_OVER_LINES', 'OFF_SHEET']);

export const FIX_ROUNDS = 4;
export const fixScore = (issues: readonly DrawingIssue[]): [number, number] => [issues.filter(x => x.severity === 'error').length, issues.filter(x => x.severity !== 'error').length];
export const betterScore = (a: readonly [number, number], b: readonly [number, number]) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
export type FixRounds = { round: number; sectioned: boolean; applied: DrawingFix[]; best: { score: [number, number]; settings: DrawingSettings; applied: number; left: DrawingIssue[] } };
export type FixRoundStep = { state: FixRounds; next?: DrawingSettings; settings: DrawingSettings; applied: DrawingFix[]; left: DrawingIssue[] };

/** A text's box on the sheet (y down): its corners in order, from its baseline point, anchor, size and angle. */
export type Quad = [XY, XY, XY, XY];
export function textBox(m: Extract<Mark, { kind: 'text' }>): Quad { return textCorners(m.at, m.text, m.size, m.anchor, m.angle ?? 0, !!m.bold); }

function axesOf(q: Quad): XY[] { return [[q[1][0] - q[0][0], q[1][1] - q[0][1]], [q[3][0] - q[0][0], q[3][1] - q[0][1]]]; }
function project(q: Quad, ax: XY): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const p of q) { const t = p[0] * ax[0] + p[1] * ax[1]; if (t < lo) lo = t; if (t > hi) hi = t; }
  return [lo, hi];
}

/** Two boxes overlap by more than `clear` along every separating axis (the separating-axis test). */
export function quadsOverlap(a: Quad, b: Quad, clear = CLEAR): boolean {
  for (const ax of [...axesOf(a), ...axesOf(b)]) {
    const l = Math.hypot(ax[0], ax[1]); if (l < 1e-12) continue;
    const u: XY = [ax[0] / l, ax[1] / l], [a0, a1] = project(a, u), [b0, b1] = project(b, u);
    if (a1 - clear <= b0 || b1 - clear <= a0) return false;
  }
  return true;
}

/** Whether a segment passes through a box (shrunk by `clear`): clipped in the box's own frame. */
export function segmentHitsQuad(p: XY, q: XY, box: Quad, clear = CLEAR): boolean {
  const o = box[0], ex: XY = [box[1][0] - o[0], box[1][1] - o[1]], ey: XY = [box[3][0] - o[0], box[3][1] - o[1]];
  const lx = Math.hypot(ex[0], ex[1]), ly = Math.hypot(ey[0], ey[1]);
  if (lx < 1e-12 || ly < 1e-12) return false;
  const ux: XY = [ex[0] / lx, ex[1] / lx], uy: XY = [ey[0] / ly, ey[1] / ly];
  const loc = (r: XY): XY => [(r[0] - o[0]) * ux[0] + (r[1] - o[1]) * ux[1], (r[0] - o[0]) * uy[0] + (r[1] - o[1]) * uy[1]];
  const a = loc(p), b = loc(q), lo = [clear, clear], hi = [lx - clear, ly - clear];
  if (hi[0] <= lo[0] || hi[1] <= lo[1]) return false;
  let t0 = 0, t1 = 1;
  for (const k of [0, 1]) {
    const d = b[k] - a[k];
    if (Math.abs(d) < 1e-15) { if (a[k] < lo[k] || a[k] > hi[k]) return false; continue; }
    let ta = (lo[k] - a[k]) / d, tb = (hi[k] - a[k]) / d;
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return true;
}

function segmentsCross(a: XY, b: XY, c: XY, d: XY): boolean {
  const o = (p: XY, q: XY, r: XY) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d), eps = 1e-12;
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
}

const cellKey = (x: number, y: number) => ((x + 32768) & 0xffff) * 65536 + ((y + 32768) & 0xffff);

/** Segments in square cells (sheet mm), to test a box against only those near it. */
export class SegmentGrid {
  private readonly cells = new Map<number, number[]>();
  constructor(readonly segs: readonly (readonly [XY, XY])[], private readonly size = 10) {
    for (let i = 0; i < segs.length; i++) {
      const [p, q] = segs[i];
      const x0 = Math.floor(Math.min(p[0], q[0]) / size), x1 = Math.floor(Math.max(p[0], q[0]) / size), y0 = Math.floor(Math.min(p[1], q[1]) / size), y1 = Math.floor(Math.max(p[1], q[1]) / size);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = cellKey(x, y), c = this.cells.get(k); if (c) c.push(i); else this.cells.set(k, [i]); }
    }
  }
  crosses(p: XY, q: XY): boolean {
    const seen = new Set<number>();
    for (let x = Math.floor(Math.min(p[0], q[0]) / this.size); x <= Math.floor(Math.max(p[0], q[0]) / this.size); x++) for (let y = Math.floor(Math.min(p[1], q[1]) / this.size); y <= Math.floor(Math.max(p[1], q[1]) / this.size); y++) {
      const c = this.cells.get(cellKey(x, y)); if (!c) continue;
      for (const i of c) { if (seen.has(i)) continue; seen.add(i); const [a, b] = this.segs[i]; if (segmentsCross(p, q, a, b)) return true; }
    }
    return false;
  }
  hits(box: Quad): boolean {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of box) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const seen = new Set<number>();
    for (let x = Math.floor(x0 / this.size); x <= Math.floor(x1 / this.size); x++) for (let y = Math.floor(y0 / this.size); y <= Math.floor(y1 / this.size); y++) {
      const c = this.cells.get(cellKey(x, y)); if (!c) continue;
      for (const i of c) { if (seen.has(i)) continue; seen.add(i); const [p, q] = this.segs[i]; if (segmentHitsQuad(p, q, box)) return true; }
    }
    return false;
  }
}

export function segments(m: Mark, out: [XY, XY][]): void {
  if (m.kind === 'line') out.push([m.a, m.b]);
  else if (m.kind === 'polyline') for (let i = 0; i + 1 < m.points.length; i++) out.push([m.points[i], m.points[i + 1]]);
  else if (m.kind === 'arc') {
    const n = Math.max(2, Math.ceil(Math.abs(m.t1 - m.t0) / (Math.PI / 16)));
    let prev: XY = [m.center[0] + m.u[0] * Math.cos(m.t0) + m.v[0] * Math.sin(m.t0), m.center[1] + m.u[1] * Math.cos(m.t0) + m.v[1] * Math.sin(m.t0)];
    for (let k = 1; k <= n; k++) {
      const t = m.t0 + (m.t1 - m.t0) * k / n, p: XY = [m.center[0] + m.u[0] * Math.cos(t) + m.v[0] * Math.sin(t), m.center[1] + m.u[1] * Math.cos(t) + m.v[1] * Math.sin(t)];
      out.push([prev, p]); prev = p;
    }
  }
}

export interface Owner { kind: 'dimension' | 'note' | 'label' | 'datum' | 'table' | 'weld' | 'balloon' | 'frame'; id?: string; view?: DimView | PictorialViewId; datumTarget?: true }
export interface Placed { owner: Owner; boxes: Quad[]; lines: [XY, XY][]; points: XY[] }

export function placedOf(g: MarkGroup): Placed {
  if (g.role === 'table') {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const m of g.marks) for (const [x, y] of m.kind === 'text' ? textBox(m) : m.kind === 'line' ? [m.a, m.b] : []) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const box: Quad = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    return { owner: { kind: 'table', id: g.id }, boxes: [box], lines: [], points: [...box] };
  }
  const owner: Owner = g.standaloneFrame ? { kind: 'frame', id: g.id, view: g.view } : g.role === 'dimension' ? { kind: 'dimension', id: g.id, view: g.view } : g.role === 'note' ? { kind: 'note', id: g.id } : g.role === 'datum' ? { kind: 'datum', id: g.id, view: g.view, ...(g.datumTarget ? { datumTarget: true as const } : {}) } : g.role === 'weld' ? { kind: 'weld', id: g.id, view: g.view } : g.role === 'balloon' ? { kind: 'balloon', id: g.id, view: g.view } : { kind: 'label', view: g.view };
  const boxes: Quad[] = [], lines: [XY, XY][] = [], points: XY[] = [];
  for (const m of g.marks) {
    if (m.kind === 'text') { const b = textBox(m); boxes.push(b); points.push(...b); }
    else { segments(m, lines); if (m.kind === 'fill') points.push(...m.points); }
  }
  for (const [p, q] of lines) points.push(p, q);
  return { owner, boxes, lines, points };
}

export const same = (a: Owner, b: Owner) => a.kind === b.kind && a.id === b.id && a.view === b.view && a.datumTarget === b.datumTarget;
export const ownerKey = (o: Owner) => `${o.datumTarget ? 'datum-target' : o.kind}:${o.id}`;

export function linearMarkPolygon(m: Mark): readonly XY[] {
  if (m.kind === 'text') return textBox(m);
  if (m.kind === 'fill') return m.points;
  if (m.kind === 'polyline' && m.role === 'frame' && m.points.length === 5) {
    const q = m.points, dx = q[1][0] - q[0][0], dy = q[1][1] - q[0][1], ex = q[3][0] - q[0][0], ey = q[3][1] - q[0][1], lx = Math.hypot(dx, dy), ly = Math.hypot(ex, ey), half = PENS[m.pen].width / 2;
    if (lx > 1e-8 && ly > 1e-8 && Math.abs(dx * ex + dy * ey) <= 1e-10 * lx * ly && Math.hypot(q[4][0] - q[0][0], q[4][1] - q[0][1]) < 1e-8 && Math.hypot(q[2][0] - q[1][0] - ex, q[2][1] - q[1][1] - ey) < 1e-8) {
      const x = dx * half / lx, y = dy * half / lx, u = ex * half / ly, v = ey * half / ly;
      return [[q[0][0] - x - u, q[0][1] - y - v], [q[1][0] + x - u, q[1][1] + y - v], [q[2][0] + x + u, q[2][1] + y + v], [q[3][0] - x + u, q[3][1] - y + v]];
    }
  }
  if (m.kind === 'line') {
    const dx = m.b[0] - m.a[0], dy = m.b[1] - m.a[1], length = Math.hypot(dx, dy), half = PENS[m.pen].width / 2;
    if (length > 1e-8) {
      const x = -dy * half / length, y = dx * half / length, u = dx * half / length, v = dy * half / length;
      return [[m.a[0] - u + x, m.a[1] - v + y], [m.b[0] + u + x, m.b[1] + v + y], [m.b[0] + u - x, m.b[1] + v - y], [m.a[0] - u - x, m.a[1] - v - y]];
    }
  }
  let points: readonly XY[], pad = 0;
  if (m.kind === 'arc') { const rx = Math.hypot(m.u[0], m.v[0]), ry = Math.hypot(m.u[1], m.v[1]); points = [[m.center[0] - rx, m.center[1] - ry], [m.center[0] + rx, m.center[1] + ry]]; pad = PENS[m.pen].width / 2; }
  else if (m.kind === 'line') { points = [m.a, m.b]; pad = PENS[m.pen].width / 2; }
  else { points = m.kind === 'hatch' ? m.rings.flat() : m.points; pad = PENS[m.pen].width / 2; }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const point of points) { x0 = Math.min(x0, point[0] - pad); y0 = Math.min(y0, point[1] - pad); x1 = Math.max(x1, point[0] + pad); y1 = Math.max(y1, point[1] + pad); }
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

export function linearPolygonsOverlap(a: readonly XY[], b: readonly XY[]): boolean {
  for (const polygon of [a, b]) for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i], q = polygon[(i + 1) % polygon.length], nx = p[1] - q[1], ny = q[0] - p[0], length = Math.hypot(nx, ny);
    if (length < 1e-8) continue;
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const point of a) { const t = point[0] * nx + point[1] * ny; a0 = Math.min(a0, t); a1 = Math.max(a1, t); }
    for (const point of b) { const t = point[0] * nx + point[1] * ny; b0 = Math.min(b0, t); b1 = Math.max(b1, t); }
    if (Math.min(a1, b1) - Math.max(a0, b0) <= 1e-8 * length) return false;
  }
  return true;
}

export function otherViewAreas(layout: SheetLayout, sheet: Pick<Sheet, 'details' | 'sections'>, own: DimView | PictorialViewId | undefined): readonly [number, number, number, number][] {
  const host = sheet.sections?.find(x => x.form === 'revolved' && `section:${x.id}` === own)?.on;
  return ALL_VIEW_IDS.filter(v => v !== own && v !== host && layout.views[v] && !layout.views[v]!.hidden).map(v => layout.views[v]!.box).concat((layout.sections ?? []).filter(x => `section:${x.section}` !== own).map(x => x.box), (sheet.sections ?? []).filter(x => x.form === 'removed' && `section:${x.id}` !== own).map(x => x.placement.box), (sheet.details ?? []).filter(x => `detail:${x.id}` !== own).map(x => x.placement.box));
}

export function onOtherView(layout: SheetLayout, sheet: Pick<Sheet, 'details' | 'sections'>, b: Quad, own: DimView | PictorialViewId | undefined): boolean {
  return otherViewAreas(layout, sheet, own).some(([x0, y0, x1, y1]) => quadsOverlap(b, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]));
}

export const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const center = (q: Quad): XY => [(q[0][0] + q[2][0]) / 2, (q[0][1] + q[2][1]) / 2];
export function ids(ps: Placed[]): { dims?: string[]; notes?: string[]; tables?: string[]; welds?: string[]; datumTargets?: string[]; frames?: string[] } {
  const dims = ps.filter(p => p.owner.kind === 'dimension').map(p => p.owner.id!), notes = ps.filter(p => p.owner.kind === 'note').map(p => p.owner.id!), tables = ps.filter(p => p.owner.kind === 'table').map(p => p.owner.id!), welds = ps.filter(p => p.owner.kind === 'weld').map(p => p.owner.id!);
  const datumTargets = ps.filter(p => p.owner.datumTarget).map(p => p.owner.id!);
  const frames = ps.filter(p => p.owner.kind === 'frame').map(p => p.owner.id!);
  return { ...(dims.length ? { dims } : {}), ...(notes.length ? { notes } : {}), ...(tables.length ? { tables } : {}), ...(welds.length ? { welds } : {}), ...(datumTargets.length ? { datumTargets } : {}), ...(frames.length ? { frames } : {}) };
}

export function rematched(d: DrawingDimension): boolean {
  const point = (p: DimPoint) => p.was !== undefined || p.second?.was !== undefined || (p.ring ?? []).some(m => m.was !== undefined);
  return d.kind === 'linear' ? point(d.a) || point(d.b) : d.kind === 'angle' ? d.a.was !== undefined || d.b.was !== undefined : d.kind === 'arc-length' ? d.arc.was !== undefined : d.kind === 'chamfer' ? d.chamfer.was !== undefined || d.adjacent.was !== undefined : d.kind === 'radial-thickness' || d.kind === 'circle-separation' ? d.first.was !== undefined || d.second.was !== undefined : d.kind === 'cylinder-diameter' ? d.cylinder.was !== undefined : d.kind === 'pcd' ? d.ring.some(m => m.was !== undefined) : d.was !== undefined;
}

export const baseView = (sheet: Pick<Sheet, 'sections' | 'details'>, v: DimView | PictorialViewId): ViewId => baseViewOf(isViewId(v) || isSectionRef(v) || isDetailRef(v) ? v : 'iso', sheet.sections ?? [], sheet.details ?? []);
export const viewName = (v: DimView | PictorialViewId) => isSectionRef(v) ? `section ${sectionLetter(v)}–${sectionLetter(v)}` : isDetailRef(v) ? `detail ${detailLetter(v)}` : `the ${v} view`;
export const twice = (a: DimView | PictorialViewId, b: DimView | PictorialViewId) => isViewId(a) && isViewId(b) ? `${a} and ${b} view` : `${isViewId(a) ? `${a} view` : viewName(a)} and ${isViewId(b) ? `${b} view` : viewName(b)}`;

export function datumLetter(sheet: Sheet, id: string, target?: true): string {
  const t = sheet.groups.find(g => g.role === 'datum' && g.id === id && g.datumTarget === target)?.marks.find(m => m.kind === 'text');
  return t && t.kind === 'text' ? t.text : id;
}

export function textOf(sheet: Sheet, id: string): string {
  const r = sheet.dimensions.find(d => d.dim.id === id);
  return r?.ok ? r.text : id;
}

export const name = (o: Owner, sheet: Sheet) => o.kind === 'frame' ? 'a standalone feature control frame' : o.kind === 'dimension' ? `dimension ${textOf(sheet, o.id!)}` : o.kind === 'note' ? 'a note' : o.kind === 'table' ? `table ${o.id}` : o.kind === 'balloon' ? `balloon ${o.id}` : o.kind === 'weld' ? `weld symbol ${o.id}` : o.kind === 'datum' ? `datum${o.datumTarget ? ' target' : ''} ${datumLetter(sheet, o.id!, o.datumTarget)}` : `the ${o.view ?? 'section'} view’s name`;
