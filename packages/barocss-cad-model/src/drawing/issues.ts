// Drawing diagnostic orchestrator (R14.2, O3): validates sheet annotations, overlaps, coverage, and runs fix rounds.
import type { BrepProjection } from '@barocss/cad';
import { viewBreaksOf } from './breaks';
import {
  betterScore, cap, center, CLEAR, FIX_ROUNDS, fixScore, ids, name, otherViewAreas, ownerKey, placedOf,
  quadsOverlap, rematched, segmentHitsQuad, SegmentGrid, segments, TABLE_CLASH, viewName,
  type DrawingFix, type DrawingIssue, type FixRounds, type FixRoundStep, type IssueContext,
  type Placed, type Quad, type SheetInputs,
} from './collision2d';
import { ambiguousFrameDimensions, ambiguousFrameMessage, frameNotes, frameRules } from './controls';
import { resolveDatumTarget, sheetDatumTargetConflicts } from './datumTargets';
import { detailScale } from './detail';
import { fmtMM, resolvePoint } from './dimensions';
import { extensionJogGeometry } from './extensionJog';
import { drawingFixControlLoss } from './fixProtection';
import { foreshortenGeometry } from './foreshorten';
import { applyFix, fixFor, linearPayloadGeometryClash, pickMover, sectionFor, verifiedAutoLinearMove } from './issueAutoFix';
import { coverage, duplicates } from './issueCoverage';
import { resolveNoteLeader } from './noteTargets';
import { buildSheet } from './sheet';
import { datumMarks } from './sheetAnnotations';
import { linearArrowPolicy } from './sheetDimensions';
import { placementOf, projectionOf, sectionExtents, type Mark } from './sheetTypes';
import { deviationPair, frameValue, presetFor, UNPRINTABLE_FIT_LIMITS, type DrawingUnits, type FrameRounding } from './standard';
import { sectionsOf, type DrawingSettings, type XY } from './types';
import { layoutSheet, scaleLabel, toSheet } from './views';

export {
  DRAWING_ISSUES_VERSION, FIX_ROUNDS, fixScore, quadsOverlap, segmentHitsQuad, SegmentGrid, textBox,
  type DrawingFix, type DrawingIssue, type DrawingIssueCode, type FixRounds, type FixRoundStep,
  type IssueContext, type Quad, type SheetInputs,
} from './collision2d';
export { coverage, duplicates } from './issueCoverage';
export { applyFix, marksClear, sectionFor } from './issueAutoFix';

const visibleEndsCache = new WeakMap<BrepProjection, { edges: BrepProjection['edges']; length: number; pts: [number, number][] }>();

function seenAt(pr: BrepProjection, p: readonly number[]): boolean {
  let entry = visibleEndsCache.get(pr);
  if (!entry || entry.edges !== pr.edges || entry.length !== pr.edges.length) {
    const pts: [number, number][] = [];
    for (const e of pr.edges) if (e.ends && e.pieces.some(x => x.visible)) for (const q of e.ends) {
      pts.push([q[0] * pr.right[0] + q[1] * pr.right[1] + q[2] * pr.right[2], q[0] * pr.up[0] + q[1] * pr.up[1] + q[2] * pr.up[2]]);
    }
    pts.sort((a, b) => a[0] - b[0]);
    entry = { edges: pr.edges, length: pr.edges.length, pts };
    visibleEndsCache.set(pr, entry);
  }
  const u = p[0] * pr.right[0] + p[1] * pr.right[1] + p[2] * pr.right[2], v = p[0] * pr.up[0] + p[1] * pr.up[1] + p[2] * pr.up[2];
  const pts = entry.pts;
  let lo = 0, hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pts[mid][0] < u - 1e-6) lo = mid + 1; else hi = mid;
  }
  for (let i = lo; i < pts.length && pts[i][0] <= u + 1e-6; i++) {
    if (Math.abs(pts[i][1] - v) <= 1e-6) return true;
  }
  return false;
}

const cellKey = (x: number, y: number) => ((x + 32768) & 0xffff) * 65536 + ((y + 32768) & 0xffff);

class LazyViewGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly globals: number[] = [];
  private readonly boxes: Float64Array;
  private readonly marks: Mark[];
  private readonly segCache: ([XY, XY][] | undefined)[];
  private readonly seen: Uint32Array;
  private stamp = 0;

  constructor(private readonly groups: IssueContext['sheet']['groups'], private readonly size = 10) {
    const marks: Mark[] = [];
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      if (g.role === 'view' || g.role === 'section' || g.role === 'detail') {
        for (let mi = 0; mi < g.marks.length; mi++) {
          const m = g.marks[mi];
          if (m.kind === 'line' || m.kind === 'polyline' || m.kind === 'arc') marks.push(m);
        }
      }
    }
    this.marks = marks;
    this.boxes = new Float64Array(marks.length * 4);
    this.segCache = new Array(marks.length);
    this.seen = new Uint32Array(marks.length);
    for (let i = 0; i < marks.length; i++) {
      const m = marks[i];
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      if (m.kind === 'line') {
        x0 = m.a[0] < m.b[0] ? m.a[0] : m.b[0];
        x1 = m.a[0] > m.b[0] ? m.a[0] : m.b[0];
        y0 = m.a[1] < m.b[1] ? m.a[1] : m.b[1];
        y1 = m.a[1] > m.b[1] ? m.a[1] : m.b[1];
      } else if (m.kind === 'arc') {
        const rx = Math.hypot(m.u[0], m.v[0]), ry = Math.hypot(m.u[1], m.v[1]);
        x0 = m.center[0] - rx; x1 = m.center[0] + rx;
        y0 = m.center[1] - ry; y1 = m.center[1] + ry;
      } else if (m.kind === 'polyline') {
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
          const k = cellKey(x, y), c = this.cells.get(k);
          if (c) c.push(i); else this.cells.set(k, [i]);
        }
      }
    }
  }

  private nextStamp(): number {
    this.stamp++;
    if (this.stamp >= 0xfffffff0) { this.seen.fill(0); this.stamp = 1; }
    return this.stamp;
  }

  private hitMark(idx: number, box: Quad, x0: number, y0: number, x1: number, y1: number): boolean {
    const off = idx * 4;
    const boxes = this.boxes;
    if (boxes[off + 2] < x0 || boxes[off] > x1 || boxes[off + 3] < y0 || boxes[off + 1] > y1) return false;
    const m = this.marks[idx];
    if (m.kind === 'line') {
      return segmentHitsQuad(m.a, m.b, box);
    }
    let segs = this.segCache[idx];
    if (!segs) {
      segs = [];
      segments(m, segs);
      this.segCache[idx] = segs;
    }
    for (let k = 0; k < segs.length; k++) {
      const [p, q] = segs[k];
      const sx0 = p[0] < q[0] ? p[0] : q[0], sx1 = p[0] > q[0] ? p[0] : q[0];
      const sy0 = p[1] < q[1] ? p[1] : q[1], sy1 = p[1] > q[1] ? p[1] : q[1];
      if (sx1 < x0 || sx0 > x1 || sy1 < y0 || sy0 > y1) continue;
      if (segmentHitsQuad(p, q, box)) return true;
    }
    return false;
  }

  hits(box: Quad): boolean {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < box.length; k++) {
      const x = box[k][0], y = box[k][1];
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const st = this.nextStamp();
    for (let i = 0; i < this.globals.length; i++) {
      const idx = this.globals[i];
      if (this.seen[idx] === st) continue;
      this.seen[idx] = st;
      if (this.hitMark(idx, box, x0, y0, x1, y1)) return true;
    }
    const gx0 = Math.floor(x0 / this.size), gx1 = Math.floor(x1 / this.size);
    const gy0 = Math.floor(y0 / this.size), gy1 = Math.floor(y1 / this.size);
    for (let x = gx0; x <= gx1; x++) for (let y = gy0; y <= gy1; y++) {
      const c = this.cells.get(cellKey(x, y));
      if (!c) continue;
      for (let i = 0; i < c.length; i++) {
        const idx = c[i];
        if (this.seen[idx] === st) continue;
        this.seen[idx] = st;
        if (this.hitMark(idx, box, x0, y0, x1, y1)) return true;
      }
    }
    return false;
  }

  toSegmentGrid(): SegmentGrid {
    const viewLines: [XY, XY][] = [];
    for (let i = 0; i < this.marks.length; i++) segments(this.marks[i], viewLines);
    return new SegmentGrid(viewLines);
  }
}

const MAX_TAGGED_CELLS_PER_SEG = 256;
const MAX_TAGGED_GRID_CELL_INSERTS = 100_000;
const MAX_TAGGED_QUERY_CELLS = 256;

class TaggedSegmentGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly oversized: number[] = [];
  private readonly segs: readonly [XY, XY][];
  private readonly owners: Int32Array;
  private readonly segBoxes: Float64Array;
  private readonly seen: Uint32Array;
  private stamp = 0;

  constructor(segs: readonly [XY, XY][], owners: readonly number[], private readonly size = 10) {
    if (!Number.isFinite(size) || !(size > 0)) {
      throw new RangeError(`TaggedSegmentGrid: cell size must be finite and positive (got ${size})`);
    }
    this.segs = segs;
    this.owners = Int32Array.from(owners);
    this.segBoxes = new Float64Array(segs.length * 4);
    this.seen = new Uint32Array(segs.length);
    let totalInserts = 0;
    for (let i = 0; i < segs.length; i++) {
      const [p, q] = segs[i];
      if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(q[0]) || !Number.isFinite(q[1])) {
        throw new RangeError(`TaggedSegmentGrid: segment ${i} contains non-finite coordinates`);
      }
      const sx0 = p[0] < q[0] ? p[0] : q[0], sx1 = p[0] > q[0] ? p[0] : q[0];
      const sy0 = p[1] < q[1] ? p[1] : q[1], sy1 = p[1] > q[1] ? p[1] : q[1];
      const off = i * 4;
      this.segBoxes[off] = sx0; this.segBoxes[off + 1] = sy0; this.segBoxes[off + 2] = sx1; this.segBoxes[off + 3] = sy1;
      const x0 = Math.floor(sx0 / size), x1 = Math.floor(sx1 / size), y0 = Math.floor(sy0 / size), y1 = Math.floor(sy1 / size);
      const nx = x1 - x0 + 1, ny = y1 - y0 + 1;
      const cellCount = nx * ny;
      if (
        !Number.isFinite(cellCount)
        || nx > MAX_TAGGED_CELLS_PER_SEG
        || ny > MAX_TAGGED_CELLS_PER_SEG
        || cellCount > MAX_TAGGED_CELLS_PER_SEG
        || totalInserts + cellCount > MAX_TAGGED_GRID_CELL_INSERTS
      ) {
        this.oversized.push(i);
        continue;
      }
      totalInserts += cellCount;
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const k = cellKey(x, y), c = this.cells.get(k);
        if (c) c.push(i); else this.cells.set(k, [i]);
      }
    }
  }

  hitsExcluding(box: Quad, excludeOwner: number, allowedMask?: Uint8Array): boolean {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < 4; i++) {
      const p = box[i];
      if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return false;
      if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
    }
    const boxes = this.segBoxes;
    const gx0 = Math.floor(x0 / this.size), gx1 = Math.floor(x1 / this.size);
    const gy0 = Math.floor(y0 / this.size), gy1 = Math.floor(y1 / this.size);
    const qCells = (gx1 - gx0 + 1) * (gy1 - gy0 + 1);
    if (!Number.isFinite(qCells) || qCells > MAX_TAGGED_QUERY_CELLS) {
      for (let i = 0; i < this.segs.length; i++) {
        const owner = this.owners[i];
        if (owner === excludeOwner || (allowedMask && !allowedMask[owner])) continue;
        const off = i * 4;
        if (boxes[off + 2] < x0 || boxes[off] > x1 || boxes[off + 3] < y0 || boxes[off + 1] > y1) continue;
        const [p, q] = this.segs[i];
        if (segmentHitsQuad(p, q, box)) return true;
      }
      return false;
    }
    this.stamp++;
    if (this.stamp >= 0xfffffff0) { this.seen.fill(0); this.stamp = 1; }
    const st = this.stamp;
    for (let x = gx0; x <= gx1; x++) {
      for (let y = gy0; y <= gy1; y++) {
        const c = this.cells.get(cellKey(x, y));
        if (!c) continue;
        for (let m = 0; m < c.length; m++) {
          const i = c[m];
          if (this.seen[i] === st) continue;
          this.seen[i] = st;
          const owner = this.owners[i];
          if (owner === excludeOwner || (allowedMask && !allowedMask[owner])) continue;
          const off = i * 4;
          if (boxes[off + 2] < x0 || boxes[off] > x1 || boxes[off + 3] < y0 || boxes[off + 1] > y1) continue;
          const [p, q] = this.segs[i];
          if (segmentHitsQuad(p, q, box)) return true;
        }
      }
    }
    for (let m = 0; m < this.oversized.length; m++) {
      const i = this.oversized[m];
      const owner = this.owners[i];
      if (owner === excludeOwner || (allowedMask && !allowedMask[owner])) continue;
      const off = i * 4;
      if (boxes[off + 2] < x0 || boxes[off] > x1 || boxes[off + 3] < y0 || boxes[off + 1] > y1) continue;
      const [p, q] = this.segs[i];
      if (segmentHitsQuad(p, q, box)) return true;
    }
    return false;
  }
}

const COLLISION_CODES = new Set<DrawingIssue['code']>(['TEXT_OVERLAP', 'TEXT_OVER_LINES', 'OFF_SHEET']);

function canReuseNonCollisionIssues(base: IssueContext, trial: IssueContext): boolean {
  if (base.views !== trial.views || base.layout !== trial.layout || base.sections !== trial.sections
    || base.elements !== trial.elements || base.callout !== trial.callout
    || base.locationOwner !== trial.locationOwner || base.fitMiss !== trial.fitMiss
    || base.followedChanged !== trial.followedChanged) return false;
  const a = base.settings, b = trial.settings;
  if (a.sheetContext !== b.sheetContext || a.datums !== b.datums || a.notes !== b.notes
    || a.datumTargets !== b.datumTargets || a.frames !== b.frames || a.breaks !== b.breaks
    || a.tables !== b.tables || a.sections !== b.sections || a.details !== b.details
    || a.arcCenterlines !== b.arcCenterlines || a.centerMarkGroups !== b.centerMarkGroups
    || a.bisectorCenterlines !== b.bisectorCenterlines || a.virtualSharps !== b.virtualSharps
    || a.centerOfMass !== b.centerOfMass || a.ordinateGroups !== b.ordinateGroups
    || a.baselineGroups !== b.baselineGroups || a.holeTables !== b.holeTables
    || a.revisionMarkers !== b.revisionMarkers || a.inspectionItems !== b.inspectionItems
    || a.edgeConditions !== b.edgeConditions || a.standard !== b.standard || a.units !== b.units
    || a.dual !== b.dual || a.precision !== b.precision || a.inchFraction !== b.inchFraction
    || a.weldSymbols !== b.weldSymbols || a.balloons !== b.balloons
    || a.tables?.length || a.balloons) return false;
  if (base.sheet.crossingBreaks?.length || trial.sheet.crossingBreaks?.length) return false;
  if ((base.sheet.sections?.length ?? 0) !== (trial.sheet.sections?.length ?? 0)
    || (base.sheet.details?.length ?? 0) !== (trial.sheet.details?.length ?? 0)
    || base.sheet.welds !== trial.sheet.welds || base.sheet.balloons !== trial.sheet.balloons) return false;
  const da = base.sheet.dimensions, db = trial.sheet.dimensions;
  if (da.length !== db.length) return false;
  for (let i = 0; i < da.length; i++) {
    const x = da[i], y = db[i];
    if (x.ok !== y.ok) return false;
    if (!x.ok || !y.ok) {
      if (x.dim !== y.dim) return false;
      continue;
    }
    if (x.kind !== y.kind || x.value !== y.value || x.text !== y.text || x.alt !== y.alt
      || x.shownPrecision !== y.shownPrecision || x.fractionFallback !== y.fractionFallback) return false;
    if (x.dim !== y.dim) {
      if (x.dim.id !== y.dim.id || x.dim.view !== y.dim.view || x.dim.kind !== y.dim.kind
        || (x.dim.kind === 'linear' && (x.dim.arrowPlacement || x.dim.extensionJog))
        || (y.dim.kind === 'linear' && (y.dim.arrowPlacement || y.dim.extensionJog))
        || (x.dim.kind === 'radius' && (x.dim.foreshorten || (y.dim.kind === 'radius' && y.dim.foreshorten)))) {
        return false;
      }
    }
  }
  return true;
}

function collectCollisionIssues(
  ctx: IssueContext,
  evalIssues: (c: IssueContext) => DrawingIssue[],
  skipFixes = false,
): DrawingIssue[] {
  const { layout, settings, sheet } = ctx, out: DrawingIssue[] = [];
  const controlByDim = new Map<string, (typeof sheet.groups)[number]['marks']>();
  if (settings.frames?.length) {
    const dimByFrame = new Map<string, string>();
    for (const f of settings.frames) if (f.dim !== undefined) dimByFrame.set(f.id, f.dim);
    for (const g of sheet.groups) if (g.role === 'control' && g.id !== undefined) {
      const dimId = dimByFrame.get(g.id);
      if (dimId !== undefined) {
        const list = controlByDim.get(dimId);
        if (list) list.push(...g.marks); else controlByDim.set(dimId, [...g.marks]);
      }
    }
  }
  const placed: Placed[] = [];
  for (const g of sheet.groups) {
    if (!(g.standaloneFrame || g.role === 'dimension' || (g.role === 'note' && !g.revisionMarker && !g.inspectionItem && !g.edgeCondition) || g.role === 'label' || g.role === 'datum' || g.role === 'table' || g.role === 'weld' || g.role === 'balloon')) continue;
    const extra = g.role === 'dimension' && g.id !== undefined ? controlByDim.get(g.id) : undefined;
    placed.push(extra ? placedOf({ ...g, marks: [...g.marks, ...extra] }) : placedOf(g));
  }
  const placedAabb = new Float64Array(placed.length * 4);
  const placedLines: [XY, XY][] = [];
  const placedLineOwners: number[] = [];
  const isDimWeldBalloon = new Uint8Array(placed.length);
  for (let i = 0; i < placed.length; i++) {
    const p = placed[i];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const b of p.boxes) for (let k = 0; k < 4; k++) {
      const pt = b[k];
      if (pt[0] < x0) x0 = pt[0]; if (pt[0] > x1) x1 = pt[0];
      if (pt[1] < y0) y0 = pt[1]; if (pt[1] > y1) y1 = pt[1];
    }
    const off = i * 4;
    placedAabb[off] = x0; placedAabb[off + 1] = y0; placedAabb[off + 2] = x1; placedAabb[off + 3] = y1;
    const dwb = p.owner.kind === 'dimension' || p.owner.kind === 'weld' || p.owner.kind === 'balloon';
    if (dwb) isDimWeldBalloon[i] = 1;
    for (const l of p.lines) { placedLines.push(l); placedLineOwners.push(i); }
  }
  const placedLinesGrid = new TaggedSegmentGrid(placedLines, placedLineOwners);
  const viewGrid = new LazyViewGrid(sheet.groups);
  let fullViewGrid: SegmentGrid | null = null;
  const realViewGrid = () => fullViewGrid ??= viewGrid.toSegmentGrid();
  const otherViewQuadsCache = new Map<string, readonly Quad[]>();
  const hitsOtherView = (b: Quad, own: typeof placed[number]['owner']['view']): boolean => {
    const k = own ?? '';
    let quads = otherViewQuadsCache.get(k);
    if (!quads) {
      quads = otherViewAreas(layout, sheet, own).map(([x0, y0, x1, y1]): Quad => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
      otherViewQuadsCache.set(k, quads);
    }
    for (let i = 0; i < quads.length; i++) if (quadsOverlap(b, quads[i])) return true;
    return false;
  };
  const flagged = new Set<string>();
  for (let i = 0; i < placed.length; i++) {
    const a = placed[i], offA = i * 4;
    const ax0 = placedAabb[offA], ay0 = placedAabb[offA + 1], ax1 = placedAabb[offA + 2], ay1 = placedAabb[offA + 3];
    if (!Number.isFinite(ax0)) continue;
    for (let j = i + 1; j < placed.length; j++) {
      const offB = j * 4;
      const bx0 = placedAabb[offB], by0 = placedAabb[offB + 1], bx1 = placedAabb[offB + 2], by1 = placedAabb[offB + 3];
      if (ax1 - CLEAR <= bx0 || bx1 - CLEAR <= ax0 || ay1 - CLEAR <= by0 || by1 - CLEAR <= ay0) continue;
      const b = placed[j];
      if (!a.boxes.some(x => b.boxes.some(y => quadsOverlap(x, y)))) continue;
      const mover = pickMover(a, b, settings), key = ownerKey(mover.owner);
      if (flagged.has(key) && mover.owner.kind !== 'label') continue; flagged.add(key);
      out.push({ code: 'TEXT_OVERLAP', severity: 'error', message: `The text of ${name(a.owner, sheet)} overlaps ${name(b.owner, sheet)}.`, ...ids([a, b]), at: center(mover.boxes[0]), ...(skipFixes ? {} : fixFor(ctx, mover, placed, realViewGrid(), evalIssues)) });
    }
  }
  for (let i = 0; i < placed.length; i++) {
    const p = placed[i];
    if (p.owner.kind === 'frame') {
      if (!flagged.has(ownerKey(p.owner)) && p.boxes.some(b => viewGrid.hits(b) || placedLinesGrid.hitsExcluding(b, i) || hitsOtherView(b, p.owner.view))) {
        flagged.add(ownerKey(p.owner));
        out.push({ code: 'TEXT_OVER_LINES', severity: 'error', message: 'The text of a standalone feature control frame lies over lines of the drawing.', ...ids([p]), at: center(p.boxes[0]) });
      }
      continue;
    }
    if (p.owner.kind === 'label') {
      if (p.boxes.some(b => viewGrid.hits(b) || hitsOtherView(b, p.owner.view))) out.push({ code: 'TEXT_OVER_LINES', severity: 'error', message: `${cap(name(p.owner, sheet))} lies over lines of the drawing: the dimensions under its view push it there (a larger sheet or a smaller scale gives room).`, ...(p.owner.view ? { view: p.owner.view } : {}), at: center(p.boxes[0]) });
      continue;
    }
    if (p.owner.kind === 'table') {
      if (!flagged.has(`table:${p.owner.id}`) && p.boxes.some(b => viewGrid.hits(b) || hitsOtherView(b, undefined))) { flagged.add(`table:${p.owner.id}`); out.push({ code: 'TEXT_OVER_LINES', severity: 'error', message: `${cap(name(p.owner, sheet))} lies over a view of the drawing.`, ...ids([p]), at: center(p.boxes[0]), ...(skipFixes ? {} : fixFor(ctx, p, placed, realViewGrid(), evalIssues)) }); }
      continue;
    }
    if (p.owner.kind === 'weld' || p.owner.kind === 'balloon') {
      if (!flagged.has(`weld:${p.owner.id}`) && p.boxes.some(b => viewGrid.hits(b) || hitsOtherView(b, p.owner.view))) { flagged.add(`weld:${p.owner.id}`); out.push({ code: 'TEXT_OVER_LINES', severity: 'error', message: `${cap(name(p.owner, sheet))} lies over lines of the drawing.`, ...ids([p]), at: center(p.boxes[0]) }); }
      continue;
    }
    if (p.owner.kind !== 'dimension') continue;
    const ownClash = linearPayloadGeometryClash(ctx, p.owner.id, p.owner.view);
    if (flagged.has(`dimension:${p.owner.id}`) && !ownClash) continue;
    const dimGroup = sheet.groups.find(g => g.role === 'dimension' && g.id === p.owner.id && g.view === p.owner.view);
    const ownPlacement =
      p.owner.view && p.owner.view !== 'dimetric' && p.owner.view !== 'trimetric'
        ? placementOf(layout, sheet, p.owner.view)
        : undefined;
    const barCrossesView = (() => {
      if (!dimGroup) return false;
      const otherRects = otherViewAreas(layout, sheet, p.owner.view);
      for (const m of dimGroup.marks) {
        if (m.kind !== 'line' || m.role !== 'dimension') continue;
        const dx = m.b[0] - m.a[0], dy = m.b[1] - m.a[1], len = Math.hypot(dx, dy);
        if (len <= 3.2) continue;
        const ux = dx / len, uy = dy / len;
        const sa: XY = [m.a[0] + ux * 1.5, m.a[1] + uy * 1.5];
        const sb: XY = [m.b[0] - ux * 1.5, m.b[1] - uy * 1.5];
        for (const [rx0, ry0, rx1, ry1] of otherRects) {
          const q: Quad = [[rx0, ry0], [rx1, ry0], [rx1, ry1], [rx0, ry1]];
          if (segmentHitsQuad(sa, sb, q)) return true;
        }
        if (ownPlacement) {
          const [vx0, vy0, vx1, vy1] = ownPlacement.box;
          const midX = (sa[0] + sb[0]) / 2, midY = (sa[1] + sb[1]) / 2;
          const insideOwnView = midX > vx0 + 1.5 && midX < vx1 - 1.5 && midY > vy0 + 1.5 && midY < vy1 - 1.5;
          if (insideOwnView) {
            const nx = -uy * 0.25, ny = ux * 0.25;
            const barQuad: Quad = [
              [sa[0] - nx, sa[1] - ny],
              [sb[0] - nx, sb[1] - ny],
              [sb[0] + nx, sb[1] + ny],
              [sa[0] + nx, sa[1] + ny],
            ];
            if (viewGrid.hits(barQuad)) return true;
          }
        }
      }
      return false;
    })();
    if (ownClash || barCrossesView || p.boxes.some(b => viewGrid.hits(b) || placedLinesGrid.hitsExcluding(b, i, isDimWeldBalloon) || hitsOtherView(b, p.owner.view))) {
      flagged.add(`dimension:${p.owner.id}`);
      const atPt = p.boxes[0] ? center(p.boxes[0]) : (p.points[0] ?? [0, 0]);
      out.push({ code: 'TEXT_OVER_LINES', severity: 'error', message: `The text of ${name(p.owner, sheet)} lies over lines of the drawing.`, ...ids([p]), at: atPt, ...(skipFixes ? {} : ownClash ? verifiedAutoLinearMove(ctx, p.owner.id, p.owner.view, evalIssues) : fixFor(ctx, p, placed, realViewGrid(), evalIssues)) });
    }
  }
  const [fx0, fy0, fx1, fy1] = layout.frame, [tx0, ty0, tx1, ty1] = layout.title;
  for (const p of placed) {
    if (p.owner.kind === 'label') continue;
    const off = p.points.some(([x, y]) => x < fx0 || x > fx1 || y < fy0 || y > fy1 || (x > tx0 && x < tx1 && y > ty0 && y < ty1));
    if (!off || flagged.has(ownerKey(p.owner))) continue;
    flagged.add(ownerKey(p.owner));
    out.push({ code: 'OFF_SHEET', severity: 'error', message: `${cap(name(p.owner, sheet))} reaches past the frame or into the title block.`, ...ids([p]), at: center(p.boxes[0] ?? [p.points[0], p.points[0], p.points[0], p.points[0]]), ...(skipFixes ? {} : fixFor(ctx, p, placed, realViewGrid(), evalIssues)) });
  }
  return out;
}

interface FixAllHandoff {
  inputs: SheetInputs;
  settings: DrawingSettings;
  ctx: IssueContext;
  issues: DrawingIssue[];
}
let fixAllHandoff: FixAllHandoff | null = null;
let handoffSheetIssues: { ctx: IssueContext; issues: DrawingIssue[] } | null = null;

export function drawingIssues(ctx: IssueContext): DrawingIssue[] {
  const hs = handoffSheetIssues;
  handoffSheetIssues = null;
  if (hs && hs.ctx.sheet === ctx.sheet && hs.ctx.settings === ctx.settings && hs.ctx.layout === ctx.layout && hs.ctx.views === ctx.views) {
    if (ctx.rebuild || !hs.issues.some(x => x.tables?.length && TABLE_CLASH.has(x.code))) {
      return hs.issues.slice();
    }
  }
  const { layout, settings, sheet } = ctx, out: DrawingIssue[] = [];
  if (!layout.fits) {
    const fitsOn = (size: DrawingSettings['sheet']) => {
      const candidate = { ...settings, sheet: size, scale: undefined };
      return layoutSheet(ctx.views, candidate, sectionExtents(candidate, ctx.sections)).fits;
    };
    const next = settings.scale !== undefined && fitsOn(settings.sheet) ? { kind: 'scale' as const }
      : settings.sheet === 'A4' && fitsOn('A3') ? { kind: 'scale' as const, sheet: 'A3' as const } : undefined;
    out.push({ code: 'VIEWS_DONT_FIT', severity: 'error', message: `The views do not fit the ${settings.sheet} sheet at the scale${settings.scale !== undefined ? ' set' : ''}.`, ...(next ? { fix: next } : {}) });
  }
  for (const why of settings.sheetContext?.stale ?? []) out.push({ code: 'SHEET_SET', severity: 'warning', message: why });
  const letters = new Map<string, string>();
  for (const d of settings.datums ?? []) {
    if (!layout.views[d.view].hidden && !datumMarks(layout, ctx.views, d, presetFor(settings))) out.push({ code: 'DATUM_LOST', severity: 'error', message: d.face ? `Datum ${d.letter}: its face in the ${d.view} view has no unique current boundary anchor.` : `Datum ${d.letter}: its edge in the ${d.view} view is no longer in the part.`, view: d.view, fix: { kind: 'remove-datum', datum: d.id } });
    const first = settings.sheetContext?.datumFirst[d.letter];
    if (settings.sheetContext ? first !== undefined && first !== d.id : letters.has(d.letter)) out.push({ code: 'DATUM_TWICE', severity: 'error', message: `Datum ${d.letter} is defined twice.`, view: d.view, fix: { kind: 'remove-datum', datum: d.id } });
    else letters.set(d.letter, d.id);
  }
  for (const note of settings.notes ?? []) if (note.leader && Object.hasOwn(note.leader, 'target')) {
    const result = resolveNoteLeader(ctx.views, note, settings);
    if (!result.ok) out.push({ code: result.code, severity: 'error', message: `Note ${note.id}: ${result.reason}`, notes: [note.id], view: note.leader.view });
    else if (layout.views[note.leader.view].hidden) out.push({ code: 'VIEW_NEEDED', severity: 'warning', message: `Note ${note.id}: its view is not shown.`, notes: [note.id], view: note.leader.view });
  }
  const targetConflicts = sheetDatumTargetConflicts(settings.datumTargets, settings.sheetContext?.allDatumTargets);
  for (const d of settings.datumTargets ?? []) {
    const result = targetConflicts.has(d) ? { ok: false as const, code: 'DATUM_TARGET_DUPLICATE' as const, reason: 'The datum target id or letter-number is defined more than once.' } : resolveDatumTarget(ctx.views[d.view], d);
    if (!result.ok) out.push({ code: result.code, severity: 'error', message: `Datum target ${d.letter}${d.number}: ${result.reason}`, datumTargets: [d.id], view: d.view });
    else if (layout.views[d.view].hidden) out.push({ code: 'VIEW_NEEDED', severity: 'warning', message: `Datum target ${d.letter}${d.number}: its ${d.view} view is not shown.`, datumTargets: [d.id], view: d.view });
    else if (d.kind === 'line' || d.kind === 'area') {
      const pr = ctx.views[d.view], pts: XY[] = d.kind === 'line' ? [d.line.from, d.line.to]
        : d.area.shape === 'circle' ? [[d.area.at[0] - d.area.d / 2, d.area.at[1] - d.area.d / 2], [d.area.at[0] + d.area.d / 2, d.area.at[1] + d.area.d / 2]]
        : [[d.area.at[0] - d.area.w / 2, d.area.at[1] - d.area.h / 2], [d.area.at[0] + d.area.w / 2, d.area.at[1] + d.area.h / 2]];
      const eps = 1e-6;
      if (pts.some(p => p[0] < pr.min[0] - eps || p[0] > pr.max[0] + eps || p[1] < pr.min[1] - eps || p[1] > pr.max[1] + eps))
        out.push({ code: 'DATUM_TARGET_OUTSIDE', severity: 'warning', message: `Datum target ${d.letter}${d.number}: its ${d.kind === 'line' ? 'line' : 'area'} lies partly outside the part in the ${d.view} view. It is placed by view points and does not follow the part; move it.`, datumTargets: [d.id], view: d.view });
    }
  }
  const preset = presetFor(settings), units: DrawingUnits[] = preset.dual ? [preset.units, preset.units === 'mm' ? 'inch' : 'mm'] : [preset.units];
  for (const r of sheet.dimensions) {
    if (!r.ok || r.kind === 'angle') continue;
    const t = r.dim.tol;
    const displayedPreset = r.shownPrecision ? { ...preset, precision: { ...preset.precision, ...r.shownPrecision } } : preset;
    for (const u of units) {
      const pair = t && t.kind !== 'fit' ? deviationPair(t.kind === 'symmetric' ? t.value : t.upper, t.kind === 'symmetric' ? -t.value : t.lower, displayedPreset, u, r.value) : null;
      const omittedFit = (u === preset.units ? r.text : r.alt)?.includes(UNPRINTABLE_FIT_LIMITS) === true;
      if (!pair?.tight && !omittedFit) continue;
      const digits = pair?.digits ?? Math.max(u === 'inch' ? 5 : 4, preset.precision[u] ?? 0), omitted = omittedFit || pair?.printable === false;
      out.push({ code: 'UNIT_PRECISION', severity: 'warning', message: `Dimension ${r.dim.id}: its tolerance is too fine to print in ${u === 'inch' ? 'inches' : 'mm'} even at ${digits} decimals. ${omitted ? 'Its limits are omitted because no numeric interval can be printed inside the true zone.' : 'Its printed limits remain inside the true zone but do not preserve enough of its width or a nonzero deviation.'} Use more decimal places or another drawing unit.`, dims: [r.dim.id], view: r.dim.view });
    }
    if (r.fractionFallback === 'below-grid' && preset.inchFraction !== undefined) {
      out.push({ code: 'UNIT_PRECISION', severity: 'warning', message: `Dimension ${r.dim.id}: its length is smaller than half of 1/${preset.inchFraction} inch, so it stays decimal instead of rounding to 0. Use a finer inch fraction denominator or decimal inches.`, dims: [r.dim.id], view: r.dim.view });
    }
    if (r.kind === 'linear' && r.dim.arrowPlacement) {
      const vp = placementOf(layout, sheet, r.dim.view);
      const d = sheet.groups.find(g => g.role === 'dimension' && g.id === r.dim.id);
      const tips = d?.marks.flatMap(m => m.kind === 'fill' && m.head ? [m.head.tip] : []);
      if (vp && !vp.hidden && tips?.length === 2) {
        const span = Math.hypot(tips[1][0] - tips[0][0], tips[1][1] - tips[0][1]);
        if (linearArrowPolicy(vp, r, span, preset, settings.scope?.kind !== 'assembly')?.crowded)
          out.push({ code: 'LINEAR_ARROWS_CROWDED', severity: 'warning', message: `Dimension ${r.dim.id}: the selected arrowheads do not fit at this sheet scale. Choose Outside or Auto, or make the view larger.`, dims: [r.dim.id], view: r.dim.view });
      }
    }
    if (r.kind === 'linear' && r.dim.extensionJog) {
      const jog = r.dim.extensionJog, vp = placementOf(layout, sheet, r.dim.view);
      if (vp && !vp.hidden) {
        let why: string | null = null;
        if (settings.scope?.kind === 'assembly') why = 'Extension jog is not supported in assembly drawings.';
        else if (vp.breaks?.length) why = 'Extension jog is not supported on a broken view.';
        else if (r.dim.hideExtension === jog.side) why = `Extension ${jog.side.toUpperCase()} is hidden; its saved jog is retained until shown.`;
        else {
          const A = toSheet(vp, r.a), B = toSheet(vp, r.b), place = toSheet(vp, r.dim.place);
          const d: XY = r.dim.orient === 'horizontal' ? [1, 0] : r.dim.orient === 'vertical' ? [0, 1] : (() => { const dx = B[0] - A[0], dy = B[1] - A[1], l = Math.hypot(dx, dy) || 1; return [dx / l, dy / l]; })();
          const n: XY = [-d[1], d[0]], dotN = (q: XY, pt: XY) => (q[0] - pt[0]) * n[0] + (q[1] - pt[1]) * n[1];
          const A2: XY = [A[0] + n[0] * dotN(place, A), A[1] + n[1] * dotN(place, A)];
          const B2: XY = [B[0] + n[0] * dotN(place, B), B[1] + n[1] * dotN(place, B)];
          const along: XY = [B2[0] - A2[0], B2[1] - A2[1]], al = Math.hypot(along[0], along[1]);
          const axis: XY = al > 1e-9 ? [along[0] / al, along[1] / al] : d;
          const res = extensionJogGeometry(jog.side === 'a' ? A : B, jog.side === 'a' ? A2 : B2, axis, jog);
          if (!res.ok) why = res.reason;
        }
        if (why) out.push({ code: 'EXTENSION_JOG_INVALID', severity: 'warning', message: `Dimension ${r.dim.id}: ${why}`, dims: [r.dim.id], view: r.dim.view });
      }
    }
    if (r.kind === 'radius' && r.dim.kind === 'radius' && r.dim.foreshorten) {
      const origin = r.dim.foreshorten.origin, vp = placementOf(layout, sheet, r.dim.view);
      if (vp && !vp.hidden) {
        const why = vp.breaks?.length
          ? 'Foreshortened radius is not supported on a broken view.'
          : !r.radiusRim ? 'No drawable arc of the referenced radius remains in this view.' : (() => {
              const fg = foreshortenGeometry(toSheet(vp, r.center), r.radius * vp.scale, toSheet(vp, r.dim.place), toSheet(vp, origin), preset.arrowLength, toSheet(vp, r.radiusRim));
              return fg.ok ? null : fg.reason;
            })();
        if (why) out.push({ code: 'FORESHORTEN_INVALID', severity: 'warning', message: `Dimension ${r.dim.id}: ${why} Move its foreshorten origin or remove foreshorten.`, dims: [r.dim.id], view: r.dim.view });
      }
    }
  }
  for (const cb of sheet.crossingBreaks ?? []) {
    if (cb.status === 'applied') continue;
    const dim = settings.dimensions.find(d => d.id === cb.dimId);
    const code = cb.status === 'conflict' ? 'CROSSING_BREAK_CONFLICT' : 'CROSSING_BREAK_INACTIVE';
    out.push({ code, severity: 'warning', message: `Dimension ${cb.dimId}: ${cb.reason ?? 'Its crossing break is inactive.'}`, dims: cb.status === 'conflict' ? [cb.dimId, cb.overId] : [cb.dimId], ...(dim ? { view: dim.view } : {}) });
  }
  if (preset.units === 'inch') for (const f of settings.frames ?? []) {
    const values: [number | undefined, FrameRounding][] = [[f.value, 'down'], [f.projected, 'up'], [f.unequal, 'nearest'], [f.composite?.value, 'down'], [f.stacked?.value, 'down']];
    if (values.some(([v, mode]) => v !== undefined && v > 0 && frameValue(v, preset, mode).tight)) out.push({ code: 'UNIT_PRECISION', severity: 'warning', message: `The ${f.characteristic} frame${f.dim === undefined ? '' : ` on dimension ${f.dim}`}: a value is too fine to print in inches even at 5 decimals, so the printed value is lower than the real one. Print this drawing in mm.`, frames: [f.id], ...(f.dim === undefined ? { view: f.view } : { dims: [f.dim] }) });
  }
  const known = new Set(settings.sheetContext?.datumLetters ?? [...letters.keys(), ...(settings.datumTargets ?? []).map(t => t.letter)]);
  const ambiguous = ambiguousFrameDimensions(settings);
  for (const f of settings.frames ?? []) {
    if (f.dim !== undefined && ambiguous.has(f.dim)) {
      out.push({ code: 'FRAME_LOST', severity: 'error', message: ambiguousFrameMessage(f), frames: [f.id] });
      continue;
    }
    for (const why of frameNotes(f, settings.standard)) out.push({ code: 'FRAME_RULE', severity: 'warning', message: `The ${f.characteristic} frame${f.dim === undefined ? '' : ` on dimension ${f.dim}`}: ${why}`, frames: [f.id], ...(f.dim === undefined ? { view: f.view } : { dims: [f.dim] }) });
    for (const why of frameRules(f)) out.push({ code: 'FRAME_RULE', severity: 'error', message: `The ${f.characteristic} frame${f.dim === undefined ? '' : ` on dimension ${f.dim}`}: ${why}`, frames: [f.id], ...(f.dim === undefined ? { view: f.view } : { dims: [f.dim] }) });
    if (f.dim === undefined) {
      const placement = placementOf(layout, sheet, f.view), projection = projectionOf(ctx.views, sheet, f.view);
      if (!placement || !projection) out.push({ code: 'FRAME_VIEW_MISSING', severity: 'error', message: `A standalone ${f.characteristic} frame has no current ${viewName(f.view)}. The saved frame is retained.`, frames: [f.id], view: f.view });
      else if (placement.hidden) out.push({ code: 'VIEW_NEEDED', severity: 'warning', message: `A standalone ${f.characteristic} frame is in ${viewName(f.view)}, which is not shown.`, frames: [f.id], view: f.view });
      const missing = [...new Set([...f.datums, ...(f.composite?.datums ?? []), ...(f.stacked?.datums ?? [])])].filter(l => !known.has(l));
      if (missing.length) out.push({ code: 'DATUM_UNDEFINED', severity: 'error', message: `A standalone ${f.characteristic} frame refers to datum${missing.length > 1 ? 's' : ''} ${missing.join(', ')}, which the drawing does not have.`, frames: [f.id], view: f.view });
      continue;
    }
    const r = sheet.dimensions.find(x => x.dim.id === f.dim);
    if (!r?.ok) { out.push({ code: 'FRAME_LOST', severity: 'error', message: `A ${f.characteristic} frame (${f.characteristic === 'position' ? 'Ø' : ''}${f.value}) belongs to a dimension that is ${r ? 'lost' : 'gone'}.`, ...(r ? { dims: [f.dim] } : {}), fix: { kind: 'remove-frame', frame: f.id } }); continue; }
    const missing = [...new Set([...f.datums, ...(f.composite?.datums ?? []), ...(f.stacked?.datums ?? [])])].filter(l => !known.has(l));
    if (missing.length) out.push({ code: 'DATUM_UNDEFINED', severity: 'error', message: `The ${f.characteristic} frame on ${r.text} refers to datum${missing.length > 1 ? 's' : ''} ${missing.join(', ')}, which the drawing does not have.`, dims: [f.dim], view: r.dim.view });
  }
  for (const ac of sheet.arcCenterlines ?? []) {
    if (!ac.ok) out.push({ code: 'ARC_CENTERLINE_LOST', severity: 'error', message: `Curved centerline ${ac.item.id} in ${viewName(ac.item.view)} is lost: ${ac.reason}`, view: ac.item.view, fix: { kind: 'remove-arc-centerline', id: ac.item.id } });
    else if (ac.item.first.was !== undefined || ac.item.second.was !== undefined) out.push({ code: 'REMATCHED', severity: 'warning', message: `Curved centerline ${ac.item.id} in ${viewName(ac.item.view)}: an arc edge it follows was matched again after an edit. Check it.`, view: ac.item.view });
  }
  for (const cmg of sheet.centerMarkGroups ?? []) {
    if (!cmg.ok) out.push({ code: 'CENTER_MARK_GROUP_LOST', severity: 'error', message: `Hole row ${cmg.item.id} in ${viewName(cmg.item.view)} is lost: ${cmg.reason}`, view: cmg.item.view, fix: { kind: 'remove-center-mark-group', id: cmg.item.id } });
    else if (cmg.item.members.some(m => m.was !== undefined)) out.push({ code: 'REMATCHED', severity: 'warning', message: `Hole row ${cmg.item.id} in ${viewName(cmg.item.view)}: a hole edge it follows was matched again after an edit. Check it.`, view: cmg.item.view });
  }
  for (const cl of sheet.bisectorCenterlines ?? []) {
    if (!cl.ok) out.push({ code: 'BISECTOR_CENTERLINE_LOST', severity: 'error', message: `Centerline ${cl.item.id} in ${viewName(cl.item.view)} is lost: ${cl.reason}`, view: cl.item.view, fix: { kind: 'remove-bisector-centerline', id: cl.item.id } });
    else if (cl.item.first.was !== undefined || cl.item.second.was !== undefined) out.push({ code: 'REMATCHED', severity: 'warning', message: `Centerline ${cl.item.id} in ${viewName(cl.item.view)}: a straight edge it follows was matched again after an edit. Check it.`, view: cl.item.view });
  }
  for (const vs of sheet.virtualSharps ?? []) {
    if (!vs.ok) out.push({ code: 'VIRTUAL_SHARP_LOST', severity: 'error', message: `Virtual sharp ${vs.item.id} in ${viewName(vs.item.view)} is lost: ${vs.reason}`, view: vs.item.view, fix: { kind: 'remove-virtual-sharp', id: vs.item.id } });
    else if (vs.item.first.was !== undefined || vs.item.second.was !== undefined) out.push({ code: 'REMATCHED', severity: 'warning', message: `Virtual sharp ${vs.item.id} in ${viewName(vs.item.view)}: a straight edge it follows was matched again after an edit. Check it.`, view: vs.item.view });
  }
  for (const cm of sheet.centerOfMass ?? []) {
    if (!cm.ok) out.push({ code: 'CENTER_OF_MASS_LOST', severity: 'error', message: `Center of mass ${cm.item.id} in ${viewName(cm.item.view)} is lost: ${cm.reason}`, view: cm.item.view, fix: { kind: 'remove-center-of-mass', id: cm.item.id } });
  }
  for (const og of sheet.ordinateGroups ?? []) {
    if (!og.ok) { out.push({ code: 'ORDINATE_ORIGIN_LOST', severity: 'error', message: `Ordinate group ${og.group.id} in ${viewName(og.group.view)} is lost: ${og.reason}`, view: og.group.view, fix: { kind: 'remove-ordinate-group', id: og.group.id } }); continue; }
    if (og.group.origin.was !== undefined) out.push({ code: 'REMATCHED', severity: 'warning', message: `Ordinate group ${og.group.id} in ${viewName(og.group.view)}: its origin reference was matched again after an edit. Check it.`, view: og.group.view });
    for (const m of og.members) {
      if (!m.ok) out.push({ code: 'ORDINATE_MEMBER_LOST', severity: 'error', message: `Ordinate ${og.group.id}.${m.member.id} in ${viewName(og.group.view)} is lost: ${m.reason}`, view: og.group.view, fix: { kind: 'remove-ordinate-member', groupId: og.group.id, memberId: m.member.id } });
      else if (m.member.point.was !== undefined) out.push({ code: 'REMATCHED', severity: 'warning', message: `Ordinate ${og.group.id}.${m.member.id} in ${viewName(og.group.view)}: its reference was matched again after an edit. Check it.`, view: og.group.view });
    }
  }
  for (const bg of sheet.baselineGroups ?? []) {
    if (!bg.ok) { out.push({ code: 'BASELINE_ORIGIN_LOST', severity: 'error', message: `Baseline group ${bg.group.id} in ${viewName(bg.group.view)} is lost: ${bg.reason}`, view: bg.group.view, fix: { kind: 'remove-baseline-group', id: bg.group.id } }); continue; }
    if (bg.group.origin.was !== undefined) out.push({ code: 'REMATCHED', severity: 'warning', message: `Baseline group ${bg.group.id} in ${viewName(bg.group.view)}: its origin reference was matched again after an edit. Check it.`, view: bg.group.view });
    for (const m of bg.members) {
      if (!m.ok) out.push({ code: 'BASELINE_MEMBER_LOST', severity: 'error', message: `Baseline ${bg.group.id}.${m.member.id} in ${viewName(bg.group.view)} is lost: ${m.reason}`, view: bg.group.view, fix: { kind: 'remove-baseline-member', groupId: bg.group.id, memberId: m.member.id } });
      else if (m.member.point.was !== undefined) out.push({ code: 'REMATCHED', severity: 'warning', message: `Baseline ${bg.group.id}.${m.member.id} in ${viewName(bg.group.view)}: its reference was matched again after an edit. Check it.`, view: bg.group.view });
    }
  }
  for (const ht of sheet.holeTables ?? []) {
    if (!ht.ok) { out.push({ code: 'HOLE_TABLE_ORIGIN_LOST', severity: 'error', message: `Hole table ${ht.table.id} in ${viewName(ht.table.view)} is lost: ${ht.reason}`, view: ht.table.view, fix: { kind: 'remove-hole-table', id: ht.table.id } }); continue; }
    if (ht.table.origin.was !== undefined) out.push({ code: 'REMATCHED', severity: 'warning', message: `Hole table ${ht.table.id} in ${viewName(ht.table.view)}: its origin reference was matched again after an edit. Check it.`, view: ht.table.view });
    for (const m of ht.members) {
      if (!m.ok) out.push({ code: 'HOLE_TABLE_MEMBER_LOST', severity: 'error', message: `Hole table ${ht.table.id} tag ${m.member.tag} (${m.member.owner}) is unresolved: ${m.reason}`, view: ht.table.view, fix: { kind: 'remove-hole-table-member', tableId: ht.table.id, memberId: m.member.id } });
      else if (m.member.rim.was !== undefined) out.push({ code: 'REMATCHED', severity: 'warning', message: `Hole table ${ht.table.id} tag ${m.member.tag}: its rim reference was matched again after an edit. Check it.`, view: ht.table.view });
    }
  }
  for (const rm of sheet.revisionMarkers ?? []) {
    if (!rm.ok) out.push({ code: rm.code, severity: 'error', message: `Revision marker ${rm.marker.id} (rev ${rm.marker.revision}): ${rm.reason}`, at: rm.marker.at, fix: { kind: 'remove-revision-marker', id: rm.marker.id } });
  }
  for (const ii of sheet.inspectionItems ?? []) {
    if (ii.status === 'lost' || ii.status === 'stale') out.push({ code: ii.status === 'lost' ? 'INSPECTION_ITEM_LOST' : 'INSPECTION_ITEM_STALE', severity: 'error', message: `Inspection item #${ii.item.number} (${ii.item.id} → ${ii.item.dim}): ${ii.reason}`, fix: { kind: 'remove-inspection-item', id: ii.item.id } });
    else if (ii.reusedFromRevision) out.push({ code: 'INSPECTION_NUMBER_REUSED', severity: 'warning', message: `Inspection item #${ii.item.number} (${ii.item.id}) reuses a number previously assigned in revision ${ii.reusedFromRevision} to a different requirement.` });
  }
  for (const ec of sheet.edgeConditions ?? []) {
    if (!ec.ok) out.push({ code: ec.code, severity: 'error', message: `Edge condition ${ec.item.id} in ${viewName(ec.item.view)}: ${ec.reason}`, view: ec.item.view, fix: { kind: 'remove-edge-condition', id: ec.item.id } });
    else if (ec.item.edge.was !== undefined) out.push({ code: 'REMATCHED', severity: 'warning', message: `Edge condition ${ec.item.id} in ${viewName(ec.item.view)}: its target edge was matched again after an edit. Check it.`, view: ec.item.view });
  }
  for (const r of sheet.dimensions) {
    if (!r.ok) { out.push({ code: 'DIMENSION_LOST', severity: 'error', message: `A ${r.dim.kind} dimension in ${viewName(r.dim.view)} is lost: ${r.reason}${drawingFixControlLoss(settings, { kind: 'remove', dim: r.dim.id }).length ? ' Fix all retains this dimension and its authored controls for review.' : ''}`, dims: [r.dim.id], view: r.dim.view, fix: { kind: 'remove', dim: r.dim.id } }); continue; }
    if (r.dim.kind === 'linear') {
      const pr = projectionOf(ctx.views, ctx.sheet, r.dim.view);
      const on = pr ? [r.dim.a, r.dim.b].filter(p => { if (p.at !== 'end') return false; const current = resolvePoint(pr, p); return current !== null && !seenAt(pr, current); }) : [];
      const sec = on.length ? sectionFor(ctx, r.dim) : null;
      if (on.length) out.push({ code: 'DIM_ON_HIDDEN', severity: 'warning', message: `Dimension ${r.text} measures to ${on.length > 1 ? 'hidden lines' : 'a hidden line'} in ${viewName(r.dim.view)}: ${sec?.text ?? 'a section through it would show it (none is added for it).'}`, dims: [r.dim.id], view: r.dim.view, ...(sec?.fix ? { fix: sec.fix } : {}) });
    }
    if (rematched(r.dim)) out.push({ code: 'REMATCHED', severity: 'warning', message: `Dimension ${r.text}: an edge it measures was matched again after an edit. Check it measures what you meant.`, dims: [r.dim.id], view: r.dim.view, fix: { kind: 'accept', dim: r.dim.id } });
  }
  for (const t of ctx.followedChanged ?? []) out.push({ code: 'FOLLOWED_CHANGED', severity: 'warning', message: `A frame ${t}.` });
  if (ctx.fitMiss) for (const r of sheet.dimensions) if (r.ok && r.kind === 'diameter') {
    const why = ctx.fitMiss(r.dim.edge, r.value);
    if (why) out.push({ code: 'FIT_ROW_MISSING', severity: 'error', message: `Dimension ${r.text}: its tolerance class has no limits here — ${why.replace(/^\[FIT_TABLE_MISS\] /, '')}.`, dims: [r.dim.id], view: r.dim.view });
  }
  if (sheet.welds?.unshown.length) out.push({ code: 'WELD_NOT_SHOWN', severity: 'warning', message: `Weld${sheet.welds.unshown.length > 1 ? 's' : ''} ${sheet.welds.unshown.join(', ')}: no edge of the joint is visible in the front, top or right view, so no symbol is drawn. The weld list holds ${sheet.welds.unshown.length > 1 ? 'them' : 'it'}; a section or a detail view would show ${sheet.welds.unshown.length > 1 ? 'them' : 'it'}.` });
  if (sheet.balloons?.unclear.length) {
    const u = sheet.balloons.unclear, many = u.length > 1;
    const views = [...new Set(sheet.balloons.placed.filter(p => u.includes(p.no)).map(p => p.view))];
    const beside = views.length ? `the ${views.join(', ')} view${views.length > 1 ? 's' : ''}` : 'the assigned views';
    out.push({ code: 'BALLOON_NOT_CLEAR', severity: 'warning', message: `Balloon${many ? 's' : ''} ${u.join(', ')}: no clear room beside ${beside}, so ${many ? 'they sit' : 'it sits'} at the nearest place, over other marks. A larger sheet or a smaller scale gives room.` });
  }
  if (sheet.balloons?.noEdge.length) {
    const n = sheet.balloons.noEdge, many = n.length > 1;
    const shown = (['iso', 'front', 'top', 'right'] as const).filter(view => !layout.views[view].hidden);
    const where = shown.length ? `in the ${shown[0]} view${shown.length > 1 ? ` or any other shown base view (${shown.slice(1).join(', ')})` : ''}` : 'on this sheet because no base view is shown';
    out.push({ code: 'BALLOON_NO_EDGE', severity: 'warning', message: `BOM line${many ? 's' : ''} ${n.join(', ')}: no edge of ${many ? 'their items is' : 'its item is'} visible ${where}, so no balloon is drawn. The BOM table holds ${many ? 'them' : 'it'}.` });
  }
  for (const m of sheet.detailsMissing ?? []) {
    const d = settings.details?.find(x => x.id === m.id), parent = d ? (d.view.startsWith('section:') ? `section ${d.view.slice(8)}–${d.view.slice(8)}` : `the ${d.view} view`) : 'its parent';
    if (m.why === 'parent') out.push({ code: 'DETAIL_PARENT_MISSING', severity: 'error', message: `Detail ${m.id}: ${parent} is not on the sheet, so the detail is not drawn.`, fix: { kind: 'remove-detail', detail: m.id } });
    else if (m.why === 'empty') out.push({ code: 'DETAIL_EMPTY', severity: 'warning', message: `Detail ${m.id}: its circle on ${parent} holds no line of the part.`, view: `detail:${m.id}`, fix: { kind: 'remove-detail', detail: m.id } });
    else out.push({ code: 'DETAIL_NO_ROOM', severity: 'error', message: `Detail ${m.id}: no free room on the sheet for it at ${scaleLabel(detailScale(d ?? {}, ctx.layout.scale))}. A larger sheet, a smaller scale for it, or placing it by hand gives room.` });
  }
  for (const m of sheet.sectionsMissing ?? []) {
    const x = sectionsOf(settings).find(y => y.id === m.id);
    if (m.why === 'room') out.push({ code: 'SECTION_NO_ROOM', severity: 'error', message: `Section ${m.id}–${m.id} (removed): no free room on the sheet for it at ${scaleLabel(x?.removed?.scale ?? ctx.layout.scale)}. A larger sheet, a smaller scale for it, or placing it by hand gives room.` });
    else out.push({ code: 'SECTION_NO_VIEW', severity: 'error', message: `Section ${m.id}–${m.id} (revolved): no view shows its plane edge-on to turn it onto, so it is not drawn. A removed section shows the same cut face.` });
  }
  (settings.breaks ?? []).forEach((b, index) => {
    if (settings.sheetContext && settings.sheetContext.n !== 1) return;
    if ((['front', 'top', 'right'] as const).some(id => (!ctx.layout.views[id].hidden || ctx.settings.sheetContext?.allViews.includes(id)) && viewBreaksOf(ctx.views[id], [b]).length)) return;
    out.push({ code: 'BREAK_NO_VIEW', severity: 'warning', message: `The break along ${b.axis.toUpperCase()} from ${fmtMM(b.from)} to ${fmtMM(b.to)} shortens no view: it misses the part, or no view shown has its axis across or up.`, fix: { kind: 'remove-break', index } });
  });
  for (const tb of sheet.tables ?? []) if (tb.error) out.push({ code: 'TABLE_SOURCE', severity: 'error', message: `Table ${tb.id} has no rows from its source: ${tb.error}.`, tables: [tb.id] });
  let cachedBefore: DrawingIssue[] | undefined;
  let cachedBeforeNonColl: DrawingIssue[] | undefined;
  const evalIssues = (c: IssueContext): DrawingIssue[] => {
    if (c.sheet === ctx.sheet && !c.rebuild) {
      return cachedBefore ??= drawingIssues(c);
    }
    if (!c.rebuild && canReuseNonCollisionIssues(ctx, c)) {
      if (!cachedBefore) cachedBefore = drawingIssues({ ...ctx, rebuild: undefined });
      if (!cachedBeforeNonColl) cachedBeforeNonColl = cachedBefore.filter(x => !COLLISION_CODES.has(x.code));
      const coll = collectCollisionIssues(c, drawingIssues, true);
      return [...cachedBeforeNonColl, ...coll];
    }
    return drawingIssues(c);
  };
  out.push(...collectCollisionIssues(ctx, evalIssues));
  out.push(...(settings.sheetContext ? [] : [...duplicates(ctx), ...coverage(ctx)]));
  for (const x of out) if (!x.fix && x.tables?.length && TABLE_CLASH.has(x.code)) x.message += ' Nothing clears it: the table has no room on this sheet, on A3 or at a smaller standard scale; make it smaller or show fewer views.';
  return out;
}

function sameLayoutSettings(a: DrawingSettings, b: DrawingSettings): boolean {
  return a.sheet === b.sheet && a.scale === b.scale && a.projection === b.projection
    && a.room === b.room && a.views === b.views && a.breaks === b.breaks
    && a.sections === b.sections && a.titleBlock === b.titleBlock && a.sheetContext === b.sheetContext;
}

function buildIssueContextWithLayout(i: SheetInputs, cachedLayout?: { settings: DrawingSettings; layout: ReturnType<typeof layoutSheet> }): IssueContext {
  const layout = cachedLayout && sameLayoutSettings(cachedLayout.settings, i.settings)
    ? cachedLayout.layout
    : layoutSheet(i.views, i.settings, sectionExtents(i.settings, i.sections));
  const sheet = buildSheet(i.views, layout, i.settings, { ...i.meta, callout: i.callout }, i.sections);
  const layoutEntry = { settings: i.settings, layout };
  return { views: i.views, layout, settings: i.settings, sheet, callout: i.callout, ...(i.locationOwner ? { locationOwner: i.locationOwner } : {}), ...(i.sections ? { sections: i.sections } : {}), ...(i.elements ? { elements: i.elements } : {}), ...(i.fitMiss ? { fitMiss: i.fitMiss } : {}), ...(i.followedChanged?.length ? { followedChanged: i.followedChanged } : {}), ...(i.fastenerSizes ? { fastenerSizes: i.fastenerSizes } : {}), rebuild: settings => buildIssueContextWithLayout({ ...i, settings }, layoutEntry) };
}

export function issueContext(i: SheetInputs): IssueContext {
  const h = fixAllHandoff;
  fixAllHandoff = null;
  if (h && h.settings === i.settings && h.inputs.views === i.views && h.inputs.callout === i.callout
    && h.inputs.locationOwner === i.locationOwner && h.inputs.sections === i.sections
    && h.inputs.elements === i.elements && h.inputs.fitMiss === i.fitMiss
    && h.inputs.followedChanged === i.followedChanged && h.inputs.fastenerSizes === i.fastenerSizes
    && h.inputs.meta === i.meta) {
    handoffSheetIssues = { ctx: h.ctx, issues: h.issues };
    return h.ctx;
  }
  return buildIssueContextWithLayout(i);
}

export function fixAll(i: SheetInputs, max = 40, only: (fix: DrawingFix, issue: DrawingIssue) => boolean = () => true): { settings: DrawingSettings; applied: DrawingFix[]; left: DrawingIssue[] } {
  let settings = i.settings, ctx = issueContext(i), issues = drawingIssues(ctx);
  const applied: DrawingFix[] = [], tried = new Set<string>();
  for (let n = 0; n < max; n++) {
    const next = [...issues.filter(x => x.severity === 'error'), ...issues.filter(x => x.severity === 'warning')].find(x => x.fix && !drawingFixControlLoss(settings, x.fix).length && only(x.fix, x) && !tried.has(JSON.stringify(x.fix)));
    if (!next) break;
    const key = JSON.stringify(next.fix); tried.add(key);
    const changed = applyFix(ctx, next.fix!);
    if (JSON.stringify(changed) === JSON.stringify(settings)) continue;
    settings = changed; applied.push(next.fix!);
    ctx = issueContext({ ...i, settings }); issues = drawingIssues(ctx);
  }
  fixAllHandoff = { inputs: i, settings, ctx, issues };
  return { settings, applied, left: issues };
}

export function fixRoundsStart(i: SheetInputs): FixRounds {
  const left = drawingIssues(issueContext(i));
  return { round: 0, sectioned: true, applied: [], best: { score: fixScore(left), settings: i.settings, applied: 0, left } };
}

export const fixRoundsOutcome = (state: FixRounds): FixRoundStep => ({ state, settings: state.best.settings, applied: state.applied.slice(0, state.best.applied), left: state.best.left });

export function fixRound(state: FixRounds, i: SheetInputs, only: (fix: DrawingFix, issue: DrawingIssue) => boolean = () => true): FixRoundStep {
  let best = state.best;
  if (state.round > 0) {
    const left = drawingIssues(issueContext(i)), score = fixScore(left);
    if (betterScore(score, best.score)) best = { score, settings: i.settings, applied: state.applied.length, left };
  }
  if (state.round >= FIX_ROUNDS) return fixRoundsOutcome({ ...state, best });
  const again = state.sectioned, r = fixAll(i, 40, (fix, issue) => (again || fix.kind !== 'auto-dimension') && only(fix, issue));
  if (!r.applied.length) return fixRoundsOutcome({ ...state, best });
  const next: FixRounds = { round: state.round + 1, sectioned: r.applied.some(f => f.kind === 'add-section'), applied: [...state.applied, ...r.applied], best };
  return { ...fixRoundsOutcome(next), next: r.settings };
}
