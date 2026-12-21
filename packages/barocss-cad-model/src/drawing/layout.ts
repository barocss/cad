// Auto layout (R14.3, O4): the views chosen and laid out so their dimensions have room, then Auto-dimension.
//
// - Views: the front and top views always; the right view dropped when it adds nothing (no circle shows round in it,
//   no curve, every straight edge's position already in the top or front view, no retained annotations); the
//   isometric view as set.
// - Room: Auto-dimension says how much sheet room each view side's rows take; the layout spaces the views by it
//   (`settings.room`), and the two run in turn until every side has its rows (at most four rounds). What still overlaps
//   after a round gets the issue list's moves.
// - Scale and sheet: first the scales at which the smallest hole is at least MIN_HOLE_ON_PAPER_MM across on paper,
//   largest first (or the one set), on the sheet set then A3 for an A4 sheet: the first giving nothing crowded and no
//   error on the issue list. Only if none: the largest clean scale below them. Else the attempt with the fewest errors.
import { refusal } from '../engine/refusal';
import { elementNotes, withElementNotes } from './elementCallouts';
import { autoDimensions, holesOf, levels, retainedDimensions, type AutoDimensionReport } from './auto';
import { roundIn, type Resolved } from './dimensions';
import { drawingIssues, fixAll, issueContext, quadsOverlap, segmentHitsQuad, textBox, type DrawingIssue, type IssueContext, type Quad, type SheetInputs } from './issues';
import { presetFor } from './standard';
import { basicBox, dimensionMarks, frameMarks, placementOf, sectionExtents, type Mark } from './sheet';
import { ORIENTATIONS, SCALES, layoutSheet, scaleLabel, viewsFor, type Orientation } from './views';
import { ALL_VIEW_IDS, ROOM_SIDES, VIEW_IDS, type DimView, type DrawingSettings, type DrawingViews, type SheetViewId, type ViewId, type ViewRoom, type XY } from './types';

export const AUTO_LAYOUT_VERSION = 'cad-studio-auto-layout-v1';

const ROUNDS = 4;
const SAME = 1e-6;
/**
 * The smallest hole's diameter on paper (mm) for a layout to read well. An estimate (O4), not from a standard: below
 * it a hole's centre lines, leader and callout crowd it. A clean layout below it is taken only when no readable one is.
 */
export const MIN_HOLE_ON_PAPER_MM = 2.5;

export interface AutoLayoutReport {
  contract: typeof AUTO_LAYOUT_VERSION;
  views: SheetViewId[]; dropped: SheetViewId[];
  scale: number; sheet: DrawingSettings['sheet'];
  /** Layouts tried (each a round of layout and Auto-dimension). */
  tried: number;
  dimensions: AutoDimensionReport;
  /** What is left on the issue list (none when it found a clean drawing). */
  left: DrawingIssue[];
  /** Whether the smallest hole is MIN_HOLE_ON_PAPER_MM or more on paper (false: no clean layout reads so well). */
  readable: boolean;
}

const near = (a: number, b: number) => Math.abs(a - b) <= SAME * Math.max(1, Math.abs(a), Math.abs(b));
const inAll = (xs: readonly number[], ys: readonly number[]) => xs.every(x => ys.some(y => near(x, y)));

/** Whether the right view shows anything the front and top views do not (for a part they show whole). */
export function rightAddsNothing(views: DrawingViews): boolean {
  const right = views.right, top = views.top, front = views.front;
  for (const e of right.edges) {
    if (!e.pieces.some(p => p.visible)) continue;
    if (e.circle && roundIn(right, e)) return false;
    if (e.kind === 'curve' || (e.circle && !e.ends)) return false;
  }
  // Its straight edges' positions: across (model Y) among the top view's, up (model Z) among the front view's.
  const across = [...levels(right, 0).map(m => m.x), right.min[0], right.max[0]], up = [...levels(right, 1).map(m => m.x), right.min[1], right.max[1]];
  const topY = [...levels(top, 1).map(m => m.x), top.min[1], top.max[1]], frontZ = [...levels(front, 1).map(m => m.x), front.min[1], front.max[1]];
  return inAll(across, topY) && inAll(up, frontZ);
}

/** The views to show: as set, less a right view that adds nothing and holds no retained annotations. */
export function chooseViews(views: DrawingViews, settings: DrawingSettings): { views: SheetViewId[]; dropped: SheetViewId[] } {
  const base: SheetViewId[] = settings.views ?? [...VIEW_IDS];
  const keptInRight = retainedDimensions(settings).some(d => d.view === 'right') || (settings.notes ?? []).some(n => n.leader?.view === 'right');
  if (base.includes('right') && !keptInRight && rightAddsNothing(views)) return { views: base.filter(v => v !== 'right'), dropped: ['right'] };
  return { views: base, dropped: [] };
}

/**
 * How much a view tells (R14.3b, O7): its visible edges, each circle that shows round three times over, less half
 * its hidden ones (a view with fewer hidden lines reads better).
 */
export function information(pr: DrawingViews['front']): number {
  let visible = 0, hidden = 0, round = 0;
  for (const e of pr.edges) for (const p of e.pieces) { if (p.ink === false) continue; if (p.visible) visible++; else hidden++; }
  const seen = new Set<string>();
  for (const e of pr.edges) if (e.circle && roundIn(pr, e)) { const k = e.circle.center.map(x => Math.round(x * 1e6)).join(',') + `|${Math.round(e.circle.radius * 1e6)}`; if (!seen.has(k)) { seen.add(k); round++; } }
  return visible + 3 * round - 0.5 * hidden;
}

/**
 * The front view's side for Auto (R14.3b, O7): the side the right view looks from, when it tells clearly more than the
 * front (a fifth more, and two more); else the front as it is. A set side, retained annotations or a drawing set keeps the front.
 */
export function frontByInformation(views: DrawingViews, settings: DrawingSettings): { orientation: Orientation; why: string } | null {
  // Auto lays out one sheet at a time. Front from changes the orientation of the whole drawing.
  if (settings.sheets?.length || (settings.sheetContext?.of ?? 1) > 1) return null;
  if (settings.orientation || retainedDimensions(settings).length || (settings.notes ?? []).some(n => n.leader) || (settings.datums ?? []).length || settings.frames?.some(f => f.dim === undefined)) return null;
  const front = information(views.front), right = information(views.right);
  if (!(right > 1.2 * front && right > front + 2)) return null;
  const t = views.right.toward, orientation = ORIENTATIONS.find(o => { const v = viewsFor(o).front.toward; return Math.abs(v[0] - t[0]) < 1e-9 && Math.abs(v[1] - t[1]) < 1e-9; })!;
  return { orientation, why: `the side now seen as the right view shows more (${Math.round(right)} against ${Math.round(front)}: visible edges, round circles three times, less half the hidden lines)` };
}

/** Room for each side: the larger of what it had and what its rows took, to the next half millimetre. */
function grown(room: ViewRoom, needs: AutoDimensionReport['needs']): ViewRoom {
  const out: ViewRoom = {};
  const keys = new Set<string>([...VIEW_IDS, ...Object.keys(room), ...Object.keys(needs)]);
  for (const v of keys) {
    const rView = (room as Record<string, Partial<Record<(typeof ROOM_SIDES)[number], number>>>)[v];
    const nView = (needs as Record<string, Partial<Record<(typeof ROOM_SIDES)[number], number>>>)[v];
    for (const k of ROOM_SIDES) {
      const x = Math.max(rView?.[k] ?? 0, nView?.[k] ?? 0);
      if (x > 0) ((out as Record<string, Partial<Record<(typeof ROOM_SIDES)[number], number>>>)[v] ??= {})[k] = Math.ceil(x * 2) / 2;
    }
  }
  return out;
}
const sameRoom = (a: ViewRoom, b: ViewRoom) => JSON.stringify(a) === JSON.stringify(b);

const LABEL_STEP_MM = 2;
const labelIssue = (x: DrawingIssue) => x.code === 'TEXT_OVERLAP' || x.code === 'TEXT_OVER_LINES' || x.code === 'OFF_SHEET';
const rectangle = ([x0, y0, x1, y1]: readonly number[]): Quad => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

interface LabelArcTrig {
  readonly n: number;
  readonly cos: Float64Array;
  readonly sin: Float64Array;
}

const FULL_LABEL_ARC: LabelArcTrig = (() => {
  const n = 32, cos = new Float64Array(n + 1), sin = new Float64Array(n + 1);
  for (let k = 0; k <= n; k++) {
    const t = (2 * Math.PI) * k / n;
    cos[k] = Math.cos(t);
    sin[k] = Math.sin(t);
  }
  return { n, cos, sin };
})();

const labelArcCache = new Map<string, LabelArcTrig>();
const labelRingT0 = [NaN, NaN, NaN, NaN], labelRingT1 = [NaN, NaN, NaN, NaN];
const labelRingVal: (LabelArcTrig | undefined)[] = [undefined, undefined, undefined, undefined];
let labelRingCursor = 0;

function labelArcTable(t0: number, t1: number): LabelArcTrig {
  if (t0 === 0 && t1 === 2 * Math.PI) return FULL_LABEL_ARC;
  for (let i = 0; i < 4; i++) {
    if (labelRingT0[i] === t0 && labelRingT1[i] === t1) return labelRingVal[i]!;
  }
  const key = `${t0},${t1}`;
  let entry = labelArcCache.get(key);
  if (!entry) {
    if (labelArcCache.size >= 128) labelArcCache.clear();
    const n = Math.max(2, Math.ceil(Math.abs(t1 - t0) / (Math.PI / 16)));
    const cos = new Float64Array(n + 1), sin = new Float64Array(n + 1);
    for (let k = 0; k <= n; k++) {
      const t = t0 + (t1 - t0) * k / n;
      cos[k] = Math.cos(t);
      sin[k] = Math.sin(t);
    }
    entry = { n, cos, sin };
    labelArcCache.set(key, entry);
  }
  labelRingT0[labelRingCursor] = t0;
  labelRingT1[labelRingCursor] = t1;
  labelRingVal[labelRingCursor] = entry;
  labelRingCursor = (labelRingCursor + 1) & 3;
  return entry;
}

/** Append all 2D line segments from marks (including arrow boundaries and arc subdivisions) to out. */
function appendLabelSegments(marks: readonly Mark[], out: [XY, XY][]): void {
  for (const m of marks) {
    if (m.kind === 'line') out.push([m.a, m.b]);
    else if (m.kind === 'polyline' || m.kind === 'fill') {
      for (let k = 1; k < m.points.length; k++) out.push([m.points[k - 1], m.points[k]]);
      if (m.kind === 'fill' && m.points.length) out.push([m.points[m.points.length - 1], m.points[0]]);
    } else if (m.kind === 'arc') {
      const { n, cos, sin } = labelArcTable(m.t0, m.t1);
      const cx = m.center[0], cy = m.center[1], ux = m.u[0], uy = m.u[1], vx = m.v[0], vy = m.v[1];
      let prev: XY = [cx + ux * cos[0] + vx * sin[0], cy + uy * cos[0] + vy * sin[0]];
      for (let k = 1; k <= n; k++) {
        const p: XY = [cx + ux * cos[k] + vx * sin[k], cy + uy * cos[k] + vy * sin[k]];
        out.push([prev, p]);
        prev = p;
      }
    }
  }
}

function quadBounds(q: Quad): [number, number, number, number] {
  let x0 = q[0][0], y0 = q[0][1], x1 = x0, y1 = y0;
  for (let k = 1; k < 4; k++) {
    const x = q[k][0], y = q[k][1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

function anyQuadOverlaps(b: Quad, bx0: number, by0: number, bx1: number, by1: number, qs: readonly Quad[], aabbs: Float64Array, margin: number): boolean {
  const pad = margin + 1e-6;
  for (let i = 0; i < qs.length; i++) {
    const o = i * 4;
    if (bx1 < aabbs[o] - pad || bx0 > aabbs[o + 2] + pad || by1 < aabbs[o + 1] - pad || by0 > aabbs[o + 3] + pad) continue;
    if (quadsOverlap(b, qs[i], margin)) return true;
  }
  return false;
}

function anySegmentHitsQuad(a: XY, b: XY, sx0: number, sy0: number, sx1: number, sy1: number, qs: readonly Quad[], aabbs: Float64Array, margin: number): boolean {
  const pad = margin + 1e-6;
  for (let i = 0; i < qs.length; i++) {
    const o = i * 4;
    if (sx1 < aabbs[o] - pad || sx0 > aabbs[o + 2] + pad || sy1 < aabbs[o + 1] - pad || sy0 > aabbs[o + 3] + pad) continue;
    if (segmentHitsQuad(a, b, qs[i], margin)) return true;
  }
  return false;
}

const clearanceCellKey = (x: number, y: number) => ((x + 32768) & 0xffff) * 65536 + ((y + 32768) & 0xffff);

class LazyClearanceGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly globals: number[] = [];
  private readonly marks: Mark[] = [];
  private readonly boxes: Float64Array;
  private readonly segCache: ([XY, XY][] | undefined)[];
  private readonly seen: Uint32Array;
  private stamp = 0;

  constructor(groups: IssueContext['sheet']['groups'], id: string, controls: ReadonlySet<string | undefined>, private readonly size = 10) {
    for (const g of groups) {
      if (g.role === 'frame' || g.role === 'title') continue;
      if (g.role === 'dimension' && g.id === id) continue;
      if (g.role === 'control' && controls.has(g.id)) continue;
      for (const m of g.marks) {
        if (m.kind === 'line' || m.kind === 'polyline' || m.kind === 'fill' || m.kind === 'arc') {
          this.marks.push(m);
        }
      }
    }
    this.boxes = new Float64Array(this.marks.length * 4);
    this.segCache = new Array(this.marks.length);
    this.seen = new Uint32Array(this.marks.length);
    for (let i = 0; i < this.marks.length; i++) {
      const m = this.marks[i];
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      if (m.kind === 'line') {
        x0 = m.a[0] < m.b[0] ? m.a[0] : m.b[0]; x1 = m.a[0] > m.b[0] ? m.a[0] : m.b[0];
        y0 = m.a[1] < m.b[1] ? m.a[1] : m.b[1]; y1 = m.a[1] > m.b[1] ? m.a[1] : m.b[1];
      } else if (m.kind === 'arc') {
        const rx = Math.hypot(m.u[0], m.v[0]), ry = Math.hypot(m.u[1], m.v[1]);
        x0 = m.center[0] - rx; x1 = m.center[0] + rx;
        y0 = m.center[1] - ry; y1 = m.center[1] + ry;
      } else if (m.kind === 'polyline' || m.kind === 'fill') {
        for (let k = 0; k < m.points.length; k++) {
          const px = m.points[k][0], py = m.points[k][1];
          if (px < x0) x0 = px; if (px > x1) x1 = px;
          if (py < y0) y0 = py; if (py > y1) y1 = py;
        }
      }
      if (!Number.isFinite(x0)) continue;
      const off = i * 4;
      this.boxes[off] = x0; this.boxes[off + 1] = y0; this.boxes[off + 2] = x1; this.boxes[off + 3] = y1;
      const gx0 = Math.floor(x0 / size), gx1 = Math.floor(x1 / size);
      const gy0 = Math.floor(y0 / size), gy1 = Math.floor(y1 / size);
      if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 64) {
        this.globals.push(i);
      } else {
        for (let x = gx0; x <= gx1; x++) for (let y = gy0; y <= gy1; y++) {
          const k = clearanceCellKey(x, y), c = this.cells.get(k);
          if (c) c.push(i); else this.cells.set(k, [i]);
        }
      }
    }
  }

  private hitMark(idx: number, box: Quad, bx0: number, by0: number, bx1: number, by1: number): boolean {
    const off = idx * 4;
    if (this.boxes[off + 2] < bx0 || this.boxes[off] > bx1 || this.boxes[off + 3] < by0 || this.boxes[off + 1] > by1) return false;
    const m = this.marks[idx];
    if (m.kind === 'line') return segmentHitsQuad(m.a, m.b, box);
    let segs = this.segCache[idx];
    if (!segs) {
      segs = [];
      appendLabelSegments([m], segs);
      this.segCache[idx] = segs;
    }
    for (let k = 0; k < segs.length; k++) {
      const [p, q] = segs[k];
      const sx0 = p[0] < q[0] ? p[0] : q[0], sx1 = p[0] > q[0] ? p[0] : q[0];
      const sy0 = p[1] < q[1] ? p[1] : q[1], sy1 = p[1] > q[1] ? p[1] : q[1];
      if (sx1 < bx0 || sx0 > bx1 || sy1 < by0 || sy0 > by1) continue;
      if (segmentHitsQuad(p, q, box)) return true;
    }
    return false;
  }

  hits(box: Quad, bx0: number, by0: number, bx1: number, by1: number): boolean {
    this.stamp++;
    if (this.stamp >= 0xfffffff0) { this.seen.fill(0); this.stamp = 1; }
    const st = this.stamp;
    for (let i = 0; i < this.globals.length; i++) {
      const idx = this.globals[i];
      if (this.seen[idx] === st) continue;
      this.seen[idx] = st;
      if (this.hitMark(idx, box, bx0, by0, bx1, by1)) return true;
    }
    const gx0 = Math.floor(bx0 / this.size), gx1 = Math.floor(bx1 / this.size);
    const gy0 = Math.floor(by0 / this.size), gy1 = Math.floor(by1 / this.size);
    for (let x = gx0; x <= gx1; x++) for (let y = gy0; y <= gy1; y++) {
      const c = this.cells.get(clearanceCellKey(x, y));
      if (!c) continue;
      for (let i = 0; i < c.length; i++) {
        const idx = c[i];
        if (this.seen[idx] === st) continue;
        this.seen[idx] = st;
        if (this.hitMark(idx, box, bx0, by0, bx1, by1)) return true;
      }
    }
    return false;
  }
}

/** Fixed obstacles for one dimension, in sheet mm. Its own control frame moves with it. */
function labelClearance(ctx: IssueContext, id: string, view: DimView): (marks: Mark[]) => boolean {
  const controls = new Set(ctx.settings.frames?.filter(f => f.dim === id).map(f => f.id));
  const boxes: Quad[] = [];
  for (const g of ctx.sheet.groups) {
    if (g.role === 'frame' || g.role === 'title') continue;
    if (g.role === 'dimension' && g.id === id) continue;
    if (g.role === 'control' && controls.has(g.id!)) continue;
    for (const m of g.marks) {
      if (m.kind === 'text') boxes.push(textBox(m));
    }
  }
  for (const t of ctx.sheet.tables ?? []) boxes.push(rectangle(t.box));
  const grid = new LazyClearanceGrid(ctx.sheet.groups, id, controls);
  const host = ctx.sheet.sections?.find(s => s.form === 'revolved' && `section:${s.id}` === view)?.on;
  const areas: Quad[] = [];
  for (const v of ALL_VIEW_IDS) {
    if (v !== view && v !== host && ctx.layout.views[v] && !ctx.layout.views[v]!.hidden) {
      areas.push(rectangle(ctx.layout.views[v]!.box));
    }
  }
  for (const v of ctx.layout.sections ?? []) if (`section:${v.section}` !== view) areas.push(rectangle(v.box));
  for (const v of ctx.sheet.sections ?? []) if (v.form === 'removed' && `section:${v.id}` !== view) areas.push(rectangle(v.placement.box));
  for (const v of ctx.sheet.details ?? []) if (`detail:${v.id}` !== view) areas.push(rectangle(v.placement.box));
  const boxAabbs = new Float64Array(boxes.length * 4);
  for (let i = 0; i < boxes.length; i++) {
    const [ax0, ay0, ax1, ay1] = quadBounds(boxes[i]);
    boxAabbs[i * 4] = ax0; boxAabbs[i * 4 + 1] = ay0; boxAabbs[i * 4 + 2] = ax1; boxAabbs[i * 4 + 3] = ay1;
  }
  const areaAabbs = new Float64Array(areas.length * 4);
  for (let i = 0; i < areas.length; i++) {
    const [ax0, ay0, ax1, ay1] = quadBounds(areas[i]);
    areaAabbs[i * 4] = ax0; areaAabbs[i * 4 + 1] = ay0; areaAabbs[i * 4 + 2] = ax1; areaAabbs[i * 4 + 3] = ay1;
  }
  const title = rectangle(ctx.layout.title), [x0, y0, x1, y1] = ctx.layout.frame;
  return marks => {
    const text: Quad[] = [];
    for (const m of marks) {
      if (m.kind === 'text') {
        const b = textBox(m);
        for (let k = 0; k < 4; k++) {
          const x = b[k][0], y = b[k][1];
          if (!(x >= x0 && x <= x1 && y >= y0 && y <= y1)) return false;
        }
        text.push(b);
      }
    }
    const lines: [XY, XY][] = [];
    appendLabelSegments(marks, lines);
    for (const [a, b] of lines) {
      if (!(a[0] >= x0 && a[0] <= x1 && a[1] >= y0 && a[1] <= y1)) return false;
      if (!(b[0] >= x0 && b[0] <= x1 && b[1] >= y0 && b[1] <= y1)) return false;
    }
    // Extension lines can cross their own part and other dimension lines. They must not cross another text or view.
    for (const b of text) {
      if (quadsOverlap(b, title, 0)) return false;
      const [bx0, by0, bx1, by1] = quadBounds(b);
      if (anyQuadOverlaps(b, bx0, by0, bx1, by1, boxes, boxAabbs, 0.2)) return false;
      if (grid.hits(b, bx0, by0, bx1, by1)) return false;
      if (anyQuadOverlaps(b, bx0, by0, bx1, by1, areas, areaAabbs, 0)) return false;
    }
    for (const [a, b] of lines) {
      if (segmentHitsQuad(a, b, title, 0)) return false;
      const sx0 = Math.min(a[0], b[0]), sy0 = Math.min(a[1], b[1]), sx1 = Math.max(a[0], b[0]), sy1 = Math.max(a[1], b[1]);
      if (anySegmentHitsQuad(a, b, sx0, sy0, sx1, sy1, boxes, boxAabbs, 0.2)) return false;
      if (anySegmentHitsQuad(a, b, sx0, sy0, sx1, sy1, areas, areaAabbs, 0)) return false;
    }
    return true;
  };
}

/** Additional positions between the existing 8 mm rows. Neither the measurement direction nor its references change. */
function* labelPlaces(r: Extract<Resolved, { ok: true }>, scale: number, reach: number): Generator<XY> {
  const p = r.dim.place;
  if (r.kind === 'linear') {
    const d: XY = r.dim.orient === 'horizontal' ? [1, 0] : r.dim.orient === 'vertical' ? [0, 1] : [r.b[0] - r.a[0], r.b[1] - r.a[1]];
    const len = Math.hypot(...d), n: XY = [-d[1] / len, d[0] / len];
    for (let mm = LABEL_STEP_MM; mm <= reach; mm += LABEL_STEP_MM) for (const sign of [1, -1]) yield [p[0] + sign * n[0] * mm / scale, p[1] + sign * n[1] * mm / scale];
  } else if (r.kind === 'radius' || r.kind === 'diameter') {
    const angle = Math.atan2(p[1] - r.center[1], p[0] - r.center[0]), start = Math.hypot(p[0] - r.center[0], p[1] - r.center[1]) * scale;
    for (let mm = 0; mm <= reach; mm += LABEL_STEP_MM) for (let k = 0; k < 16; k++) {
      if (!mm && !k) continue;
      const a = angle + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI / 8, radius = (start + mm) / scale;
      yield [r.center[0] + Math.cos(a) * radius, r.center[1] + Math.sin(a) * radius];
    }
  }
}

/** Move only automatic labels left in collision. A failed search leaves the dimension and its issue intact. */
function placeDimensionLabelsWith(initial: IssueContext, populateFixes: boolean): { settings: DrawingSettings; left: DrawingIssue[] } {
  let ctx = initial;
  let left = drawingIssues(populateFixes || !ctx.rebuild ? ctx : { ...ctx, rebuild: undefined });
  const ids = [...new Set(left.filter(labelIssue).flatMap(x => x.dims ?? []))];
  if (!ids.length) return { settings: ctx.settings, left };
  const signature = (x: DrawingIssue) => JSON.stringify([x.code, x.severity, x.dims, x.notes, x.tables, x.welds, x.view]);
  for (const id of ids) {
    const r = ctx.sheet.dimensions.find((d): d is Extract<Resolved, { ok: true }> => d.ok && d.dim.id === id);
    if (!r?.dim.auto || !ctx.rebuild || !left.some(x => labelIssue(x) && x.dims?.includes(id))) continue;
    const v = placementOf(ctx.layout, ctx.sheet, r.dim.view);
    // A broken view has a nonlinear model-to-paper map. Keep its existing placement path.
    if (!v || v.breaks?.length || !(v.scale > 0)) continue;
    const clear = labelClearance(ctx, id, r.dim.view), frame = ctx.settings.frames?.find(f => f.dim === id), rebuild = ctx.rebuild;
    const preset = presetFor(ctx.settings);
    const beforeCounts = new Map<string, number>();
    for (const x of left) {
      const sig = signature(x);
      beforeCounts.set(sig, (beforeCounts.get(sig) ?? 0) + 1);
    }
    const reach = Math.hypot(ctx.layout.frame[2] - ctx.layout.frame[0], ctx.layout.frame[3] - ctx.layout.frame[1]);
    for (const place of labelPlaces(r, v.scale, reach)) {
      const moved = { ...r, dim: { ...r.dim, place } } as Extract<Resolved, { ok: true }>;
      const marks = dimensionMarks(v, moved, preset);
      if (r.dim.basic) marks.push(...basicBox(marks));
      const main = marks.find((m): m is Extract<Mark, { kind: 'text' }> => m.kind === 'text');
      if (frame && main) marks.push(...frameMarks(main, frame, preset));
      if (!clear(marks)) continue;
      const settings = { ...ctx.settings, dimensions: ctx.settings.dimensions.map(d => d.id === id ? { ...d, place } : d) };
      const next = rebuild(settings), own = next.sheet.groups.filter(g => (g.role === 'dimension' && g.id === id) || (g.role === 'control' && next.settings.frames?.some(f => f.id === g.id && f.dim === id))).flatMap(g => g.marks);
      if (!own.length || !labelClearance(next, id, r.dim.view)(own)) continue;
      const issues = drawingIssues(next.rebuild ? { ...next, rebuild: undefined } : next);
      if (issues.some(x => labelIssue(x) && x.dims?.includes(id))) continue;
      const remaining = new Map(beforeCounts);
      let extra = false;
      for (const x of issues) {
        const sig = signature(x);
        const n = remaining.get(sig) ?? 0;
        if (n <= 0) { extra = true; break; }
        remaining.set(sig, n - 1);
      }
      if (extra) continue;
      ctx = next; left = issues; break;
    }
  }
  if (populateFixes && ctx !== initial && left.length > 0 && ctx.rebuild) {
    left = drawingIssues(ctx);
  }
  return { settings: ctx.settings, left };
}

/** Move only automatic labels left in collision. A failed search leaves the dimension and its issue intact. */
export function placeDimensionLabels(initial: IssueContext): { settings: DrawingSettings; left: DrawingIssue[] } {
  return placeDimensionLabelsWith(initial, true);
}

/** Auto layout with dimensions. Refuses with VIEWS_DONT_FIT if no candidate fits the projected views. */
export function autoLayout(i: SheetInputs): { settings: DrawingSettings; report: AutoLayoutReport } {
  const { views: shown, dropped } = chooseViews(i.views, i.settings);
  const retained = retainedDimensions(i.settings);
  const sheets: DrawingSettings['sheet'][] = i.settings.sheet === 'A4' ? ['A4', 'A3'] : [i.settings.sheet];
  type Attempt = { settings: DrawingSettings; dims: AutoDimensionReport; left: DrawingIssue[]; errors: number; needsFixes?: boolean };
  let best: Attempt | null = null, clean: Attempt | null = null, tried = 0;
  const smallest = Math.min(Infinity, ...holesOf(i.views, i.callout, i.locationOwner).map(h => 2 * h.radius));
  const candidates = sheets.map(sheet => {
    const base: DrawingSettings = { ...i.settings, sheet, views: shown, dimensions: retained };
    delete base.room; delete base.scale;
    const extents = sectionExtents(base, i.sections);
    const ceiling = sheet === i.settings.sheet && i.settings.scale !== undefined ? i.settings.scale : layoutSheet(i.views, base, extents).scale;
    return { base, extents, ceiling, scales: SCALES.filter(scale => scale <= ceiling + 1e-12) };
  });
  // Try the scales that make the smallest hole readable first. If none is clean, try the smaller scales.
  for (const readable of [true, false]) for (const { base, extents, scales } of candidates) {
    for (const scale of scales) {
      if ((smallest * scale >= MIN_HOLE_ON_PAPER_MM - SAME) !== readable) continue;
      let room: ViewRoom = {};
      for (let round = 0; round < ROUNDS; round++) {
        tried++;
        const s: DrawingSettings = { ...base, scale, ...(Object.keys(room).length ? { room } : {}) };
        const layout = layoutSheet(i.views, s, extents);
        if (!layout.fits) break;
        const auto = autoDimensions(i.views, layout, s, i.callout, i.elements, i.sections, i.locationOwner), placed: DrawingSettings = withElementNotes({ ...s, dimensions: auto.dimensions }, i.elements ? elementNotes(i.views, layout, i.elements) : []);
        // Once every side has room: the issue list's moves for what still overlaps (a short dimension's text, a callout
        // over lines). While a side is crowded, more room comes first.
        const crowded = auto.report.crowded.length > 0;
        const moved = crowded
          ? { settings: placed, left: drawingIssues({ ...issueContext({ ...i, settings: placed }), rebuild: undefined }) }
          : fixAll({ ...i, settings: placed }, 40, f => f.kind === 'move' || f.kind === 'move-note');
        const labels = crowded ? moved : placeDimensionLabelsWith(issueContext({ ...i, settings: moved.settings }), false);
        const done = labels.settings, left = labels.left, errors = left.filter(x => x.severity === 'error').length + auto.report.crowded.length;
        if (!best || errors < best.errors) best = { settings: done, dims: auto.report, left, errors, needsFixes: left.length > 0 };
        if (!errors) {
          const finalLeft = left.length > 0 ? drawingIssues(issueContext({ ...i, settings: done })) : left;
          if (readable) return finish(i, done, auto.report, finalLeft, shown, dropped, tried, true);
          clean = { settings: done, dims: auto.report, left: finalLeft, errors };
          break;
        }
        const next = grown(room, auto.report.needs);
        if (sameRoom(next, room)) break;
        room = next;
      }
      if (clean) break;
    }
    if (clean) break;
  }
  const take = clean ?? best;
  if (!take) {
    const sheets = candidates.map(({ base, ceiling, scales }) => ({ sheet: base.sheet, ceiling, scales }));
    const range = sheets.map(({ sheet, ceiling, scales }) => {
      if (scales.length === 0) return `${sheet} (no supported scale at or below ${scaleLabel(ceiling)})`;
      const from = scaleLabel(scales[0]), to = scaleLabel(scales[scales.length - 1]);
      return `${sheet} at ${from === to ? from : `${from} to ${to}`}`;
    }).join('; ');
    throw refusal('VIEWS_DONT_FIT', `No automatic layout fits the selected views. Search: ${range}.`, { sheets, tried });
  }
  const takeLeft = take.needsFixes ? drawingIssues(issueContext({ ...i, settings: take.settings })) : take.left;
  return finish(i, take.settings, take.dims, takeLeft, shown, dropped, tried, false);
}

/** The chosen settings, the scale left automatic where the layout would pick it anyway. */
function finish(i: SheetInputs, settings: DrawingSettings, dims: AutoDimensionReport, left: DrawingIssue[], views: SheetViewId[], dropped: SheetViewId[], tried: number, readable: boolean): { settings: DrawingSettings; report: AutoLayoutReport } {
  const scale = settings.scale!, { scale: _s, ...rest } = settings; void _s;
  const auto = layoutSheet(i.views, rest, sectionExtents(rest, i.sections)).scale;
  const out: DrawingSettings = i.settings.scale === undefined && auto === scale ? rest : settings;
  return { settings: out, report: { contract: AUTO_LAYOUT_VERSION, views, dropped, scale, sheet: settings.sheet, tried, readable, dimensions: dims, left } };
}
