// Local 2D SAT polygon collision avoidance and short-linear dimension text placement.
import type { Resolved } from './dimensions';
import { deviationsOf, dimensionValueMarks, linearArrowPolicy, textUp } from './sheetDimensions';
import { add, dot2, GAP, PENS, placementOf, sub, unit, type Mark, type MarkGroup, type Sheet } from './sheetTypes';
import type { StandardPreset } from './standard';
import { textCorners } from './text';
import { ALL_VIEW_IDS, type DrawingSettings, type XY } from './types';
import { toSheet, type SheetLayout } from './views';

const LINEAR_LABEL_CLEAR = 1.2, LABEL_NUMERIC_EPS = 1e-8;
const GRID_CELL_MM = 10, GRID_MAX_CELLS = 64, POLY_PAD_MM = 0.2;
type LabelRect = [number, number, number, number];
interface LabelObstacle {
  group?: MarkGroup;
  box: LabelRect;
  polyBox: LabelRect;
  mark?: Mark;
  region?: true;
  subsumed?: true;
  poly?: readonly XY[];
  active: boolean;
}
interface LabelPayload { own: MarkGroup; groups: MarkGroup[]; marks: Mark[]; fixed: Mark[]; box: LabelRect }
type LabelConnector = Extract<Mark, { kind: 'line' }>;
const LABEL_CONNECTOR_TERMINAL = 2 * PENS.thin.width;

const gridCellKey = (x: number, y: number) => ((x + 32768) & 0xffff) * 65536 + ((y + 32768) & 0xffff);

function polyRectForMark(m: Mark | undefined, box: LabelRect): LabelRect {
  if (m && (m.kind === 'line' || (m.kind === 'polyline' && m.role === 'frame'))) {
    return [box[0] - POLY_PAD_MM, box[1] - POLY_PAD_MM, box[2] + POLY_PAD_MM, box[3] + POLY_PAD_MM];
  }
  return box;
}

function obstacleShape(o: LabelObstacle): readonly XY[] {
  if (o.poly) return o.poly;
  return o.poly = o.mark ? labelPolygon(o.mark) : labelRectPolygon(o.box);
}

class LabelObstacleIndex {
  readonly items: LabelObstacle[] = [];
  private readonly cells = new Map<number, number[]>();
  private readonly byRow = new Map<number, number[]>();
  private readonly byCol = new Map<number, number[]>();
  private readonly globalIds: number[] = [];
  private readonly globalRows: number[] = [];
  private readonly globalCols: number[] = [];
  private readonly byGroup = new Map<MarkGroup, number[]>();
  private viewBoxes: readonly LabelRect[] = [];
  private deferred: { group: MarkGroup; box: LabelRect; mark: Mark }[] = [];
  private seen = new Uint32Array(256);
  private stamp = 0;

  setViewBoxes(boxes: readonly LabelRect[]): void {
    this.viewBoxes = boxes;
  }

  deferSubsumed(group: MarkGroup, box: LabelRect, mark: Mark): void {
    this.deferred.push({ group, box, mark });
  }

  private flushDeferred(): void {
    const deferred = this.deferred;
    if (!deferred.length) return;
    this.deferred = [];
    for (let i = 0; i < deferred.length; i++) {
      const d = deferred[i];
      this.add(d.group, d.box, d.mark, undefined, true);
    }
  }

  add(group: MarkGroup | undefined, box: LabelRect, mark: Mark | undefined, region?: true, subsumed?: true): number {
    const id = this.items.length;
    const polyBox = polyRectForMark(mark, box);
    if (!Number.isFinite(polyBox[0]) || !Number.isFinite(polyBox[1]) || !Number.isFinite(polyBox[2]) || !Number.isFinite(polyBox[3])) {
      return -1;
    }
    const item: LabelObstacle = { group, box, polyBox, mark, ...(region ? { region } : {}), ...(subsumed ? { subsumed } : {}), active: true };
    this.items.push(item);
    if (group && (group.role === 'dimension' || group.role === 'control')) {
      const list = this.byGroup.get(group);
      if (list) list.push(id); else this.byGroup.set(group, [id]);
    }
    const x0 = Math.floor(polyBox[0] / GRID_CELL_MM), x1 = Math.floor(polyBox[2] / GRID_CELL_MM);
    const y0 = Math.floor(polyBox[1] / GRID_CELL_MM), y1 = Math.floor(polyBox[3] / GRID_CELL_MM);
    const nx = x1 - x0 + 1, ny = y1 - y0 + 1;
    if (nx * ny > GRID_MAX_CELLS) {
      this.globalIds.push(id);
    } else {
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const k = gridCellKey(x, y), c = this.cells.get(k);
        if (c) c.push(id); else this.cells.set(k, [id]);
      }
    }
    // Obstacles strictly inside a shown view/section/detail box are bounded in bands by that region box itself.
    if (!subsumed) {
      if (ny > GRID_MAX_CELLS) this.globalRows.push(id);
      else for (let y = y0; y <= y1; y++) { const r = this.byRow.get(y); if (r) r.push(id); else this.byRow.set(y, [id]); }
      if (nx > GRID_MAX_CELLS) this.globalCols.push(id);
      else for (let x = x0; x <= x1; x++) { const c = this.byCol.get(x); if (c) c.push(id); else this.byCol.set(x, [id]); }
    }
    return id;
  }

  deactivateGroup(group: MarkGroup, onlyMarks?: ReadonlySet<Mark>): void {
    const ids = this.byGroup.get(group);
    if (!ids) return;
    for (const id of ids) {
      const item = this.items[id];
      if (!item.active) continue;
      if (!onlyMarks || (item.mark && onlyMarks.has(item.mark))) item.active = false;
    }
  }

  private nextStamp(): number {
    if (this.items.length > this.seen.length) {
      const grown = new Uint32Array(Math.max(this.items.length * 2, 256));
      grown.set(this.seen);
      this.seen = grown;
    }
    this.stamp++;
    if (this.stamp >= 0xfffffff0) { this.seen.fill(0); this.stamp = 1; }
    return this.stamp;
  }

  forEachNear(box: LabelRect, pad: number, fn: (obs: LabelObstacle) => boolean, skipSubsumed = false): boolean {
    if (!skipSubsumed && this.deferred.length) {
      for (let i = 0; i < this.viewBoxes.length; i++) {
        if (labelOverlap(box, this.viewBoxes[i], pad)) {
          this.flushDeferred();
          break;
        }
      }
    }
    const st = this.nextStamp();
    for (let i = 0; i < this.globalIds.length; i++) {
      const id = this.globalIds[i];
      if (this.seen[id] === st) continue;
      this.seen[id] = st;
      const obs = this.items[id];
      if (obs.active && (!skipSubsumed || !obs.subsumed) && fn(obs)) return true;
    }
    const x0 = Math.floor((box[0] - pad) / GRID_CELL_MM), x1 = Math.floor((box[2] + pad) / GRID_CELL_MM);
    const y0 = Math.floor((box[1] - pad) / GRID_CELL_MM), y1 = Math.floor((box[3] + pad) / GRID_CELL_MM);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const bucket = this.cells.get(gridCellKey(x, y));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const id = bucket[i];
        if (this.seen[id] === st) continue;
        this.seen[id] = st;
        const obs = this.items[id];
        if (obs.active && (!skipSubsumed || !obs.subsumed) && fn(obs)) return true;
      }
    }
    return false;
  }

  forEachInBand(isRow: boolean, lo: number, hi: number, fn: (obs: LabelObstacle) => void): void {
    const st = this.nextStamp();
    const globals = isRow ? this.globalRows : this.globalCols;
    const map = isRow ? this.byRow : this.byCol;
    for (let i = 0; i < globals.length; i++) {
      const id = globals[i];
      if (this.seen[id] === st) continue;
      this.seen[id] = st;
      const obs = this.items[id];
      if (obs.active) fn(obs);
    }
    const c0 = Math.floor(lo / GRID_CELL_MM), c1 = Math.floor(hi / GRID_CELL_MM);
    for (let c = c0; c <= c1; c++) {
      const bucket = map.get(c);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const id = bucket[i];
        if (this.seen[id] === st) continue;
        this.seen[id] = st;
        const obs = this.items[id];
        if (obs.active) fn(obs);
      }
    }
  }
}

function labelRect(points: readonly (readonly number[])[], pad = 0): LabelRect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const point of points) { x0 = Math.min(x0, point[0]); y0 = Math.min(y0, point[1]); x1 = Math.max(x1, point[0]); y1 = Math.max(y1, point[1]); }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

function labelMarkRect(m: Mark): LabelRect {
  if (m.kind === 'text') return labelRect(textCorners(m.at, m.text, m.size, m.anchor, m.angle ?? 0, !!m.bold));
  if (m.kind === 'line') {
    const pad = PENS[m.pen].width / 2;
    const ax = m.a[0], ay = m.a[1], bx = m.b[0], by = m.b[1];
    return [(ax < bx ? ax : bx) - pad, (ay < by ? ay : by) - pad, (ax > bx ? ax : bx) + pad, (ay > by ? ay : by) + pad];
  }
  if (m.kind === 'arc') {
    const rx = Math.hypot(m.u[0], m.v[0]), ry = Math.hypot(m.u[1], m.v[1]), half = PENS[m.pen].width / 2;
    return [m.center[0] - rx - half, m.center[1] - ry - half, m.center[0] + rx + half, m.center[1] + ry + half];
  }
  return labelRect(m.kind === 'hatch' ? m.rings.flat() : m.points, m.kind === 'fill' ? 0 : PENS[m.pen].width / 2);
}

function labelIsRectangle(m: Mark): m is Extract<Mark, { kind: 'polyline' }> {
  if (m.kind !== 'polyline' || m.role !== 'frame' || m.points.length !== 5) return false;
  const q = m.points, a = sub(q[1], q[0]), b = sub(q[3], q[0]), scale = Math.hypot(...a) * Math.hypot(...b);
  return scale > LABEL_NUMERIC_EPS && Math.abs(dot2(a, b)) <= 1e-10 * scale && Math.hypot(...sub(q[4], q[0])) < LABEL_NUMERIC_EPS && Math.hypot(q[2][0] - q[1][0] - b[0], q[2][1] - q[1][1] - b[1]) < LABEL_NUMERIC_EPS;
}

/** Convex bounds retain text orientation and line direction when deciding whether an original is safe. */
export function labelPolygon(m: Mark): readonly XY[] {
  if (m.kind === 'text') return textCorners(m.at, m.text, m.size, m.anchor, m.angle ?? 0, !!m.bold);
  if (m.kind === 'fill') return m.points;
  if (labelIsRectangle(m)) {
    const q = m.points, ux = unit(sub(q[1], q[0])), uy = unit(sub(q[3], q[0])), half = PENS[m.pen].width / 2;
    return [add(add(q[0], ux, -half), uy, -half), add(add(q[1], ux, half), uy, -half), add(add(q[2], ux, half), uy, half), add(add(q[3], ux, -half), uy, half)];
  }
  if (m.kind === 'line') {
    const d = sub(m.b, m.a), length = Math.hypot(...d), half = PENS[m.pen].width / 2;
    if (length > LABEL_NUMERIC_EPS) {
      const n: XY = [-d[1] * half / length, d[0] * half / length];
      const e: XY = [d[0] * half / length, d[1] * half / length], a = add(m.a, e, -1), b = add(m.b, e);
      return [add(a, n), add(b, n), add(b, n, -1), add(a, n, -1)];
    }
  }
  const b = labelMarkRect(m); return [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]];
}

export function labelPolygonsOverlap(a: readonly XY[], b: readonly XY[]): boolean {
  for (const polygon of [a, b]) for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i], q = polygon[(i + 1) % polygon.length], n: XY = [p[1] - q[1], q[0] - p[0]], length = Math.hypot(...n);
    if (length < LABEL_NUMERIC_EPS) continue;
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const point of a) { const t = dot2(point, n); a0 = Math.min(a0, t); a1 = Math.max(a1, t); }
    for (const point of b) { const t = dot2(point, n); b0 = Math.min(b0, t); b1 = Math.max(b1, t); }
    if (Math.min(a1, b1) - Math.max(a0, b0) <= LABEL_NUMERIC_EPS * length) return false;
  }
  return true;
}

function labelOriginalBlockedList(payload: LabelPayload, obstacles: readonly LabelObstacle[], frame: readonly number[]): boolean {
  if (labelOutsideFrame(payload.box, frame, 0)) return true;
  let markRects: LabelRect[] | null = null;
  let markPolys: (readonly XY[])[] | null = null;
  for (const obstacle of obstacles) {
    if (obstacle.region || !labelOverlap(payload.box, obstacle.box)) continue;
    if (!markRects) {
      markRects = payload.marks.map(labelMarkRect);
      markPolys = payload.marks.map(labelPolygon);
    }
    for (let i = 0; i < payload.marks.length; i++) {
      if (!obstacle.mark) { if (labelOverlap(markRects[i], obstacle.box)) return true; }
      else if (labelPolygonsOverlap(markPolys![i], obstacleShape(obstacle))) return true;
    }
  }
  return false;
}

function labelOriginalBlockedIndexed(
  payload: LabelPayload,
  index: LabelObstacleIndex,
  frame: readonly number[],
  ownGroup: MarkGroup,
  movingMarks: ReadonlySet<Mark>,
  excludedGroups: ReadonlySet<MarkGroup> | null,
): boolean {
  if (labelOutsideFrame(payload.box, frame, 0)) return true;
  let markRects: LabelRect[] | null = null;
  let markPolys: (readonly XY[])[] | null = null;
  return index.forEachNear(payload.box, 0, obstacle => {
    if (obstacle.region) return false;
    if (obstacle.group) {
      if (obstacle.group === ownGroup && obstacle.mark && movingMarks.has(obstacle.mark)) return false;
      if (excludedGroups?.has(obstacle.group)) return false;
    }
    if (!labelOverlap(payload.box, obstacle.box)) return false;
    if (!markRects) {
      markRects = payload.marks.map(labelMarkRect);
      markPolys = payload.marks.map(labelPolygon);
    }
    for (let i = 0; i < payload.marks.length; i++) {
      if (!obstacle.mark) { if (labelOverlap(markRects[i], obstacle.box)) return true; }
      else if (labelPolygonsOverlap(markPolys![i], obstacleShape(obstacle))) return true;
    }
    return false;
  });
}

function joinedLabelRect(marks: readonly Mark[]): LabelRect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const m of marks) { const b = labelMarkRect(m); x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]); }
  return [x0, y0, x1, y1];
}

function labelOverlap(a: LabelRect, b: LabelRect, clear = 0): boolean {
  return Math.min(a[2] + clear, b[2]) - Math.max(a[0] - clear, b[0]) > LABEL_NUMERIC_EPS && Math.min(a[3] + clear, b[3]) - Math.max(a[1] - clear, b[1]) > LABEL_NUMERIC_EPS;
}

function labelProjection(b: LabelRect, axis: XY): [number, number] {
  const x0 = b[0] * axis[0], x1 = b[2] * axis[0], y0 = b[1] * axis[1], y1 = b[3] * axis[1];
  return [Math.min(x0, x1) + Math.min(y0, y1), Math.max(x0, x1) + Math.max(y0, y1)];
}

function shiftedLabelRect(b: LabelRect, delta: XY): LabelRect { return [b[0] + delta[0], b[1] + delta[1], b[2] + delta[0], b[3] + delta[1]]; }

function labelPayloadFast(
  dimGroups: ReadonlyMap<string, MarkGroup>,
  controlGroups: ReadonlyMap<string, MarkGroup[]>,
  settings: DrawingSettings,
  r: Extract<Resolved, { ok: true; kind: 'linear' }>,
): LabelPayload | null {
  const own = dimGroups.get(`${r.dim.view}\0${r.dim.id}`);
  if (!own) return null;
  const marks: Mark[] = [], fixed: Mark[] = [], attached: MarkGroup[] = [];
  let basic = 0, dimensionLines = 0, heads = 0;
  for (let i = 0; i < own.marks.length; i++) {
    const m = own.marks[i];
    if (m.kind === 'text') marks.push(m);
    else if (m.kind === 'polyline' && m.role === 'frame' && r.dim.basic && m.points.length === 5) { marks.push(m); basic++; }
    else if (m.kind === 'line' && (m.role === 'extension' || m.role === 'dimension')) { fixed.push(m); if (m.role === 'dimension') dimensionLines++; }
    else if (m.kind === 'fill' && m.head) { fixed.push(m); heads++; }
    else if (labelConnectorSuffix(own, m, i)) fixed.push(m);
    else return null;
  }
  if (dimensionLines !== 1 || heads !== 2 || !marks.length || basic !== (r.dim.basic ? 1 : 0)) return null;
  for (const f of settings.frames ?? []) if (f.dim === r.dim.id) {
    const matches = controlGroups.get(f.id);
    if (!matches || matches.length !== 1) return null;
    attached.push(matches[0]); marks.push(...matches[0].marks);
  }
  return { own, groups: attached, marks, fixed, box: joinedLabelRect(marks) };
}

function buildLabelObstacleIndex(groups: readonly MarkGroup[], layout: SheetLayout, placed: Pick<Sheet, 'sections' | 'details'>): LabelObstacleIndex {
  const index = new LabelObstacleIndex();
  const viewBoxes: LabelRect[] = [];
  for (const id of ALL_VIEW_IDS) { const v = layout.views[id]; if (v && !v.hidden) viewBoxes.push([...v.box]); }
  for (const s of placed.sections ?? []) viewBoxes.push([...s.placement.box]);
  for (const d of placed.details ?? []) viewBoxes.push([...d.placement.box]);
  index.setViewBoxes(viewBoxes);
  index.add(undefined, [...layout.title] as LabelRect, undefined);
  for (const g of groups) {
    if (g.role === 'frame' || g.role === 'title') continue;
    if (g.role === 'table') { index.add(g, joinedLabelRect(g.marks), undefined); continue; }
    const isViewGeom = g.role === 'view' || g.role === 'section' || g.role === 'detail';
    for (const m of g.marks) {
      const box = labelMarkRect(m);
      let subsumed = false;
      if (isViewGeom) {
        for (let i = 0; i < viewBoxes.length; i++) {
          const vb = viewBoxes[i];
          if (box[0] >= vb[0] && box[1] >= vb[1] && box[2] <= vb[2] && box[3] <= vb[3]) { subsumed = true; break; }
        }
      }
      if (subsumed) index.deferSubsumed(g, box, m);
      else index.add(g, box, m);
    }
  }
  for (let i = 0; i < viewBoxes.length; i++) index.add(undefined, viewBoxes[i], undefined, true);
  return index;
}

function labelOutsideFrame(b: LabelRect, frame: readonly number[], clear: number): boolean {
  return b[0] < frame[0] + clear - LABEL_NUMERIC_EPS || b[1] < frame[1] + clear - LABEL_NUMERIC_EPS || b[2] > frame[2] - clear + LABEL_NUMERIC_EPS || b[3] > frame[3] - clear + LABEL_NUMERIC_EPS;
}

function labelBlockedIndexed(
  b: LabelRect,
  index: LabelObstacleIndex,
  frame: readonly number[],
  candidate: boolean,
  ownGroup: MarkGroup,
  movingMarks: ReadonlySet<Mark>,
  excludedGroups: ReadonlySet<MarkGroup> | null,
): boolean {
  const clear = candidate ? LINEAR_LABEL_CLEAR : 0;
  if (labelOutsideFrame(b, frame, clear)) return true;
  return index.forEachNear(b, clear, obstacle => {
    if (!candidate && obstacle.region) return false;
    if (obstacle.group) {
      if (obstacle.group === ownGroup && obstacle.mark && movingMarks.has(obstacle.mark)) return false;
      if (excludedGroups?.has(obstacle.group)) return false;
    }
    return labelOverlap(b, obstacle.box, clear);
  }, candidate);
}

function labelBoundaryIndexed(
  start: number,
  positive: boolean,
  box: LabelRect,
  axis: XY,
  outward: XY,
  index: LabelObstacleIndex,
  ownGroup: MarkGroup,
  movingMarks: ReadonlySet<Mark>,
  excludedGroups: ReadonlySet<MarkGroup> | null,
): number {
  const [normal0, normal1] = labelProjection(box, outward), [along0, along1] = labelProjection(box, axis);
  const los: number[] = [], his: number[] = [];
  const c = LINEAR_LABEL_CLEAR;
  const ox = outward[0], oy = outward[1], ax = axis[0], ay = axis[1];
  const oxPos = ox >= 0, oyPos = oy >= 0, axPos = ax >= 0, ayPos = ay >= 0;
  const pushObs = (obstacle: LabelObstacle) => {
    if (obstacle.group) {
      if (obstacle.group === ownGroup && obstacle.mark && movingMarks.has(obstacle.mark)) return;
      if (excludedGroups?.has(obstacle.group)) return;
    }
    const b = obstacle.box;
    const b0 = b[0] - c, b1 = b[1] - c, b2 = b[2] + c, b3 = b[3] + c;
    const n0 = (oxPos ? b0 : b2) * ox + (oyPos ? b1 : b3) * oy;
    const n1 = (oxPos ? b2 : b0) * ox + (oyPos ? b3 : b1) * oy;
    if ((normal1 < n1 ? normal1 : n1) - (normal0 > n0 ? normal0 : n0) <= LABEL_NUMERIC_EPS) return;
    const e0 = (axPos ? b0 : b2) * ax + (ayPos ? b1 : b3) * ay;
    const e1 = (axPos ? b2 : b0) * ax + (ayPos ? b3 : b1) * ay;
    const lo = e0 - along1, hi = e1 - along0;
    const ilo = positive ? lo : -hi, ihi = positive ? hi : -lo;
    // Maintain sorted (lo, hi) arrays in-place via binary insertion (typical length < 32).
    let k = los.length;
    while (k > 0 && (los[k - 1] > ilo || (los[k - 1] === ilo && his[k - 1] > ihi))) {
      los[k] = los[k - 1];
      his[k] = his[k - 1];
      k--;
    }
    los[k] = ilo;
    his[k] = ihi;
  };
  if (Math.abs(ox) < 1e-12) {
    index.forEachInBand(true, box[1] - c, box[3] + c, pushObs);
  } else if (Math.abs(oy) < 1e-12) {
    index.forEachInBand(false, box[0] - c, box[2] + c, pushObs);
  } else {
    for (let i = 0; i < index.items.length; i++) {
      const obs = index.items[i];
      if (obs.active) pushObs(obs);
    }
  }
  let value = positive ? start : -start;
  for (let i = 0; i < los.length; i++) {
    if (value > los[i] - LABEL_NUMERIC_EPS && value < his[i] - LABEL_NUMERIC_EPS) value = his[i];
  }
  return positive ? value : -value;
}

function translateLabelMark(m: Mark, delta: XY): Mark {
  if (m.kind === 'text') return { ...m, at: add(m.at, delta) };
  if (m.kind === 'line') return { ...m, a: add(m.a, delta), b: add(m.b, delta) };
  if (m.kind === 'arc') return { ...m, center: add(m.center, delta) };
  if (m.kind === 'hatch') { const rings: XY[][] = []; for (const ring of m.rings) { const points: XY[] = []; for (const point of ring) points.push(add(point, delta)); rings.push(points); } return { ...m, rings }; }
  const points: XY[] = []; for (const point of m.points) points.push(add(point, delta));
  return m.kind === 'fill' && m.head ? { ...m, points, head: { ...m.head, tip: add(m.head.tip, delta) } } : { ...m, points };
}

function labelConnectorSuffix(group: MarkGroup, mark: Mark, index: number): boolean {
  if (index !== group.marks.length - 1 || mark.kind !== 'line' || mark.role !== 'leader' || mark.pen !== 'thin') return false;
  for (const m of group.marks) if (m.kind === 'fill' && m.head && Math.hypot(...sub(m.head.tip, mark.a)) < LABEL_NUMERIC_EPS) return true;
  return false;
}

function labelIncidentAt(mark: Mark, at: XY): boolean {
  if (mark.kind === 'fill' && mark.head) return Math.hypot(...sub(mark.head.tip, at)) < LABEL_NUMERIC_EPS;
  if (mark.kind !== 'line') return false;
  const d = sub(mark.b, mark.a), q = sub(at, mark.a), squared = dot2(d, d), t = squared > 0 ? dot2(q, d) / squared : -1;
  return t >= 0 && t <= 1 && Math.hypot(...sub(at, add(mark.a, d, t))) < LABEL_NUMERIC_EPS;
}

function labelRectPolygon(b: LabelRect): readonly XY[] { return [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]]; }

function labelConnectorIndexed(
  start: XY,
  box: LabelRect,
  own: readonly Mark[],
  index: LabelObstacleIndex,
  frame: readonly number[],
  ownGroup: MarkGroup,
  movingMarks: ReadonlySet<Mark>,
  excludedGroups: ReadonlySet<MarkGroup> | null,
): LabelConnector | null {
  const target: XY = [Math.max(box[0], Math.min(box[2], start[0])), Math.max(box[1], Math.min(box[3], start[1]))], d = sub(target, start), distance = Math.hypot(...d), half = PENS.thin.width / 2;
  const length = distance - GAP - half;
  if (!Number.isFinite(length) || length <= LABEL_CONNECTOR_TERMINAL + half) return null;
  const e: XY = [d[0] / distance, d[1] / distance], end = add(start, e, length);
  const line: LabelConnector = { kind: 'line', a: start, b: end, pen: 'thin', role: 'leader' };
  const lineRect = labelMarkRect(line);
  if (labelOutsideFrame(lineRect, frame, 0)) return null;
  const polygon = labelPolygon(line), tail = labelPolygon({ ...line, a: add(start, e, LABEL_CONNECTOR_TERMINAL) });
  const polyQueryBox: LabelRect = [lineRect[0] - POLY_PAD_MM, lineRect[1] - POLY_PAD_MM, lineRect[2] + POLY_PAD_MM, lineRect[3] + POLY_PAD_MM];
  const ownSet = new Set(own);
  const hit = index.forEachNear(polyQueryBox, 0, obstacle => {
    if (obstacle.group) {
      if (obstacle.group === ownGroup && obstacle.mark && movingMarks.has(obstacle.mark)) return false;
      if (excludedGroups?.has(obstacle.group)) return false;
    }
    if (!labelOverlap(polyQueryBox, obstacle.polyBox)) return false;
    const shape = obstacleShape(obstacle);
    const incident = obstacle.mark && ownSet.has(obstacle.mark) && labelIncidentAt(obstacle.mark, start);
    return labelPolygonsOverlap(incident ? tail : polygon, shape);
  });
  return hit ? null : line;
}

function commitLabelTranslation(payload: LabelPayload, delta: XY, moving: ReadonlySet<Mark>, index: LabelObstacleIndex): void {
  index.deactivateGroup(payload.own, moving);
  for (let i = 0; i < payload.own.marks.length; i++) if (moving.has(payload.own.marks[i])) {
    const movedMark = translateLabelMark(payload.own.marks[i], delta);
    payload.own.marks[i] = movedMark;
    index.add(payload.own, labelMarkRect(movedMark), movedMark);
  }
  for (const group of payload.groups) {
    index.deactivateGroup(group);
    for (let i = 0; i < group.marks.length; i++) {
      const movedMark = translateLabelMark(group.marks[i], delta);
      group.marks[i] = movedMark;
      index.add(group, labelMarkRect(movedMark), movedMark);
    }
  }
}

export function placeShortLinearText(groups: MarkGroup[], dimensions: readonly Resolved[], settings: DrawingSettings, layout: SheetLayout, placed: Pick<Sheet, 'sections' | 'details'>, p: StandardPreset): void {
  const dimGroups = new Map<string, MarkGroup>();
  const controlGroups = new Map<string, MarkGroup[]>();
  for (const g of groups) {
    if (g.role === 'dimension' && g.id !== undefined && g.view !== undefined) {
      const key = `${g.view}\0${g.id}`;
      if (!dimGroups.has(key)) dimGroups.set(key, g);
    } else if (g.role === 'control' && !g.standaloneFrame && g.id !== undefined) {
      const list = controlGroups.get(g.id);
      if (list) list.push(g); else controlGroups.set(g.id, [g]);
    }
  }
  let index: LabelObstacleIndex | null = null;
  const plain = settings.standard === undefined && settings.units === undefined && !settings.dual && settings.precision === undefined;
  const allowManualArrows = settings.scope?.kind !== 'assembly';
  for (const r of dimensions) {
    if (!r?.ok || r.kind !== 'linear') continue;
    const payload = labelPayloadFast(dimGroups, controlGroups, settings, r), v = placementOf(layout, placed, r.dim.view); if (!payload || !v || v.hidden) continue;
    const heads: Extract<Mark, { kind: 'fill' }>[] = []; for (const m of payload.fixed) if (m.kind === 'fill' && m.head) heads.push(m);
    const A2 = heads[0].head!.tip, B2 = heads[1].head!.tip, span = sub(B2, A2), length = Math.hypot(...span); if (length < LABEL_NUMERIC_EPS) continue;
    const axis: XY = [span[0] / length, span[1] / length], middle = add(A2, span, 0.5), along = labelProjection(payload.box, axis), origin = dot2(middle, axis);
    const inside = length >= 2 * p.arrowLength + 1, free = inside ? length / 2 - p.arrowLength : length / 2;
    const actual = linearArrowPolicy(v, r, length, p, allowManualArrows);
    const [lo, hi] = actual ? actual.free : [-free, free];
    const fitsSpan = along[0] >= origin + lo && along[1] <= origin + hi;
    const A = toSheet(v, r.a), B = toSheet(v, r.b), measured = add(A, sub(B, A), 0.5), normal = sub(middle, measured), distance = Math.hypot(...normal); if (distance < LABEL_NUMERIC_EPS) continue;
    const ownFixed: LabelObstacle[] = []; for (const m of payload.fixed) { const box = labelMarkRect(m); ownFixed.push({ box, polyBox: polyRectForMark(m, box), mark: m, active: true }); }
    if (fitsSpan && !labelOriginalBlockedList(payload, ownFixed, layout.frame)) continue;
    if (!index) index = buildLabelObstacleIndex(groups, layout, placed);
    const movingMarks = new Set(payload.marks);
    const excludedGroups = payload.groups.length ? new Set(payload.groups) : null;
    if (!labelOriginalBlockedIndexed(payload, index, layout.frame, payload.own, movingMarks, excludedGroups)) continue;
    const outward: XY = [normal[0] / distance, normal[1] / distance];
    const fixed = joinedLabelRect(payload.fixed), normalClear = LINEAR_LABEL_CLEAR * (Math.abs(outward[0]) + Math.abs(outward[1])), axisClear = LINEAR_LABEL_CLEAR * (Math.abs(axis[0]) + Math.abs(axis[1])), normalAmount = labelProjection(fixed, outward)[1] + normalClear - labelProjection(payload.box, outward)[0];
    const normalMove: XY = [outward[0] * Math.max(0, normalAmount), outward[1] * Math.max(0, normalAmount)], base = shiftedLabelRect(payload.box, normalMove), e = labelProjection(base, axis), f = labelProjection(fixed, axis);
    const positive = labelBoundaryIndexed(Math.max(0, f[1] + axisClear - e[0]), true, base, axis, outward, index, payload.own, movingMarks, excludedGroups);
    const negative = labelBoundaryIndexed(Math.min(0, f[0] - axisClear - e[1]), false, base, axis, outward, index, payload.own, movingMarks, excludedGroups);
    const candidates: XY[] = [normalMove, add(normalMove, axis, positive), add(normalMove, axis, negative)];
    let best: XY | null = null, bestConnector: LabelConnector | null = null, bestDistance = Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      const squared = dot2(candidate, candidate);
      if (!Number.isFinite(squared) || squared >= bestDistance - LABEL_NUMERIC_EPS || labelBlockedIndexed(shiftedLabelRect(payload.box, candidate), index, layout.frame, true, payload.own, movingMarks, excludedGroups)) continue;
      const connector = i === 0 ? null : labelConnectorIndexed(i === 1 ? B2 : A2, shiftedLabelRect(payload.box, candidate), payload.fixed, index, layout.frame, payload.own, movingMarks, excludedGroups);
      if (i !== 0 && !connector) continue;
      best = candidate; bestConnector = connector; bestDistance = squared;
    }
    const aboveTop = r.dim.orient === 'horizontal' && r.dim.view === 'top' && middle[1] < v.box[1] && !v.breaks;
    if (!best && r.dim.basic && r.dim.auto && (r.dim.orient === 'vertical' || aboveTop) && !payload.groups.length && plain
      && dot2(textUp(axis), outward) > 0) {
      const rulerLine = payload.fixed.find(mark => mark.kind === 'line' && mark.role === 'dimension')!;
      const frame = payload.marks.find(mark => mark.kind === 'polyline')!;
      const ownRulerClash = labelPolygonsOverlap(labelPolygon(frame), labelPolygon(rulerLine));
      const opposite: XY = [-outward[0], -outward[1]];
      const ruler = joinedLabelRect([...heads, rulerLine]);
      const amount = labelProjection(ruler, opposite)[1] + normalClear - labelProjection(payload.box, opposite)[0];
      const alternate: XY = [opposite[0] * amount, opposite[1] * amount];
      const box = shiftedLabelRect(payload.box, alternate);
      if (ownRulerClash && amount > 0 && (!aboveTop || box[3] + LINEAR_LABEL_CLEAR <= v.box[1])
        && !labelBlockedIndexed(box, index, layout.frame, true, payload.own, movingMarks, excludedGroups)) best = alternate;
    }
    if (!best && plain && r.dim.auto && !r.dim.basic && !r.dim.tol && !payload.groups.length && !inside) {
      const rulerInk = payload.fixed.filter(m => (m.kind === 'line' && m.role === 'dimension') || (m.kind === 'fill' && m.head));
      const rulerBox = joinedLabelRect(rulerInk);
      const liftAxis = dot2(textUp(axis), outward) >= 0 ? textUp(axis) : outward;
      const liftClear = LINEAR_LABEL_CLEAR * (Math.abs(liftAxis[0]) + Math.abs(liftAxis[1]));
      const liftAmt = Math.max(0, labelProjection(rulerBox, liftAxis)[1] + liftClear - labelProjection(payload.box, liftAxis)[0]);
      const baseLift: XY = [liftAxis[0] * liftAmt, liftAxis[1] * liftAmt];
      const lifted = shiftedLabelRect(payload.box, baseLift), le = labelProjection(lifted, axis), hf = labelProjection(joinedLabelRect(heads), axis);
      const extSpan = Math.max(2 * p.arrowLength, Math.abs(labelProjection(rulerBox, axis)[1] - labelProjection(rulerBox, axis)[0]) / 2);
      const sideCandidates: XY[] = [
        add(baseLift, axis, labelBoundaryIndexed(Math.min(0, hf[0] - axisClear - le[1]), false, lifted, axis, liftAxis, index, payload.own, movingMarks, excludedGroups)),
        add(baseLift, axis, labelBoundaryIndexed(Math.max(0, hf[1] + axisClear - le[0]), true, lifted, axis, liftAxis, index, payload.own, movingMarks, excludedGroups)),
      ];
      for (const cand of sideCandidates) {
        const shift = Math.abs(dot2(cand, axis));
        const sq = dot2(cand, cand);
        if (!Number.isFinite(sq) || shift > extSpan + (le[1] - le[0]) || sq >= bestDistance - LABEL_NUMERIC_EPS) continue;
        if (!labelBlockedIndexed(shiftedLabelRect(payload.box, cand), index, layout.frame, true, payload.own, movingMarks, excludedGroups)) {
          best = cand; bestConnector = null; bestDistance = sq;
        }
      }
    }
    if (best) {
      commitLabelTranslation(payload, best, movingMarks, index);
      if (bestConnector) {
        payload.own.marks.push(bestConnector);
        index.add(payload.own, labelMarkRect(bestConnector), bestConnector);
      }
    } else if (aboveTop && plain && r.dim.auto && r.dim.count !== undefined && !r.dim.basic && !payload.groups.length && r.dim.tol?.kind === 'symmetric') {
      const crossesExtension = payload.fixed.some(m => m.kind === 'line' && m.role === 'extension'
        && payload.marks.some(text => labelPolygonsOverlap(labelPolygon(text), labelPolygon(m))));
      if (!crossesExtension) continue;
      const deviations = deviationsOf(r.dim.tol, '', p, p.units, r.value);
      if (!deviations.printable || deviations.equal) continue;
      const [nominal, upper, lower] = dimensionValueMarks(middle, 0, 'middle', r.text, p, [deviations.upper, deviations.lower]);
      const gap = 0.1 + labelMarkRect(upper)[3] - labelMarkRect(lower)[1];
      const stacked = [nominal, upper, translateLabelMark(lower, [0, Math.max(0, gap)])];
      const box = joinedLabelRect(stacked);
      const rulerInk = payload.fixed.filter(m => m.kind === 'line' && m.role === 'dimension');
      const upperInk = joinedLabelRect([...heads, ...rulerInk])[1];
      const delta: XY = [0, upperInk - LINEAR_LABEL_CLEAR - box[3]];
      if (!labelBlockedIndexed(shiftedLabelRect(box, delta), index, layout.frame, true, payload.own, movingMarks, excludedGroups)) {
        index.deactivateGroup(payload.own, movingMarks);
        const translated = stacked.map(mark => translateLabelMark(mark, delta));
        payload.own.marks = [...payload.fixed, ...translated];
        for (const m of translated) index.add(payload.own, labelMarkRect(m), m);
      }
    }
  }
}
