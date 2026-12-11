// Diagnostic rules for duplicate dimensions and drawing coverage (holes, steps, overall extents).
import type { BrepProjection, ProjectedEdge } from '@barocss/cad';
import { axisOf, holesOf, levels, type Hole } from './auto';
import { baseView, ORTHO, SAME, twice, type DrawingFix, type DrawingIssue, type IssueContext } from './collision2d';
import { resolvePoint, type Resolved } from './dimensions';
import { sameLinearDependency, samePointDependency } from './measurement';
import { projectionOf, type Sheet } from './sheetTypes';
import type { DimPoint, ViewId, XY } from './types';

const round = (v: number) => Math.round(v / SAME) * SAME;
const OUTLINE_REL = 1e-4;
const PATTERN_RE = /_p\d+(?:\.|\||$)/;

const EMPTY_EDGES: readonly ProjectedEdge[] = [];
const edgeIndexCache = new WeakMap<BrepProjection, { edges: readonly ProjectedEdge[]; length: number; byName: Map<string, ProjectedEdge[]> }>();
function edgesByName(pr: BrepProjection, name: string): readonly ProjectedEdge[] {
  let entry = edgeIndexCache.get(pr);
  if (!entry || entry.edges !== pr.edges || entry.length !== pr.edges.length) {
    const byName = new Map<string, ProjectedEdge[]>();
    for (const e of pr.edges) {
      let list = byName.get(e.name);
      if (!list) { list = []; byName.set(e.name, list); }
      list.push(e);
    }
    entry = { edges: pr.edges, length: pr.edges.length, byName };
    edgeIndexCache.set(pr, entry);
  }
  return entry.byName.get(name) ?? EMPTY_EDGES;
}

const covOwnersCache = new Map<string, string>();
const covPatternOwnersCache = new Map<string, string>();
function ownerKeyOf(edge: string, pattern = false): string {
  const cache = pattern ? covPatternOwnersCache : covOwnersCache;
  let cached = cache.get(edge);
  if (cached !== undefined) return cached;
  const out = new Set<string>();
  for (const face of edge.split('|')) {
    const name = face.replace(/~sil\d*$/, ''), slash = name.lastIndexOf('/', name.indexOf('.')), dot = name.indexOf('.', slash + 1);
    let id = dot < 0 ? name : name.slice(0, dot);
    if (pattern) id = id.replace(/_p\d+$/, '');
    if (!/^(.*\/)?section(\d+|_[A-Za-z0-9_-]+)$/.test(id)) out.add(id);
  }
  cached = out.size ? [...out].sort().join('\0') : '';
  if (cache.size >= 4096) cache.clear();
  cache.set(edge, cached);
  return cached;
}

function circleOf(pr: BrepProjection, edgeName: string, point: readonly number[]): ProjectedEdge['circle'] {
  for (const edge of edgesByName(pr, edgeName)) if (edge.circle) {
    const center = edge.circle.center;
    if (Math.abs(center[0] - point[0]) <= SAME && Math.abs(center[1] - point[1]) <= SAME && Math.abs(center[2] - point[2]) <= SAME) return edge.circle;
  }
  return null;
}

function coaxialCircles(a: NonNullable<ProjectedEdge['circle']>, b: NonNullable<ProjectedEdge['circle']>): boolean {
  const n = a.normal, bn = b.normal, d = [a.center[0] - b.center[0], a.center[1] - b.center[1], a.center[2] - b.center[2]];
  const dot = n[0] * bn[0] + n[1] * bn[1] + n[2] * bn[2], along = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
  return Math.abs(dot) > 1 - SAME && Math.hypot(d[0] - along * n[0], d[1] - along * n[1], d[2] - along * n[2]) <= SAME;
}

export function duplicates(ctx: IssueContext): DrawingIssue[] {
  const out: DrawingIssue[] = [], seen = new Map<string, Extract<Resolved, { ok: true }>[]>();
  for (const r of ctx.sheet.dimensions) {
    if (!r.ok) continue;
    let key: string;
    if (r.kind === 'linear' && r.dim.orient !== 'aligned') {
      const k = r.dim.orient === 'horizontal' ? 0 : 1, lo = Math.min(r.a[k], r.b[k]), hi = Math.max(r.a[k], r.b[k]);
      key = `L|${axisOf(baseView(ctx.sheet, r.dim.view), k)}|${round(lo)}|${round(hi)}|${r.dim.count ?? 1}`;
    } else if (r.kind === 'diameter' || r.kind === 'radius') key = `C|${r.dim.view}|${round(r.center[0])}|${round(r.center[1])}|${round(r.radius)}`;
    else if (r.kind === 'arc-length') key = `AL|${r.dim.view}|${round(r.center[0])}|${round(r.center[1])}|${round(r.radius)}|${round(r.startAngle)}|${round(r.sweep)}`;
    else if (r.kind === 'chamfer') key = `CH|${r.dim.view}|${round(r.midpoint[0])}|${round(r.midpoint[1])}|${round(r.value)}`;
    else if (r.kind === 'radial-thickness') key = `RT|${r.dim.view}|${round(r.center[0])}|${round(r.center[1])}|${round(r.innerRadius)}|${round(r.outerRadius)}`;
    else if (r.kind === 'cylinder-diameter') key = `CD|${r.dim.view}|${r.dim.cylinder.face}|${round(r.radius)}`;
    else if (r.kind === 'circle-separation') {
      const a = `${round(r.centerA[0])},${round(r.centerA[1])},${round(r.radiusA)}`;
      const b = `${round(r.centerB[0])},${round(r.centerB[1])},${round(r.radiusB)}`;
      const pair = a <= b ? `${a}|${b}` : `${b}|${a}`;
      key = `CS|${r.dim.view}|${r.mode}|${pair}`;
    }
    else continue;
    const bucket = seen.get(key) ?? [];
    let had: Extract<Resolved, { ok: true }> | undefined;
    for (const previous of bucket) {
      if (previous.kind !== 'linear' || r.kind !== 'linear') { had = previous; break; }
      const pv = projectionOf(ctx.views, ctx.sheet, previous.dim.view), rv = projectionOf(ctx.views, ctx.sheet, r.dim.view);
      if (pv && rv && sameLinearDependency(previous, pv, r, rv, axisOf(baseView(ctx.sheet, r.dim.view), r.dim.orient === 'horizontal' ? 0 : 1), ctx.locationOwner)) { had = previous; break; }
    }
    if (!had) { bucket.push(r); seen.set(key, bucket); continue; }
    const drop = r.dim.auto && !had.dim.auto ? r : had.dim.auto && !r.dim.auto ? had : r;
    out.push({ code: 'DUPLICATE', severity: 'warning', message: `${r.text} is given twice (${twice(had.dim.view, r.dim.view)}).`, dims: [had.dim.id, r.dim.id], view: r.dim.view, fix: { kind: 'remove', dim: drop.dim.id } });
  }
  return out;
}

function givenAlong(sheet: Sheet, axis: string): number[] {
  const out: number[] = [];
  for (const r of sheet.dimensions) {
    if (!r.ok || r.kind !== 'linear' || r.dim.orient === 'aligned') continue;
    const k = r.dim.orient === 'horizontal' ? 0 : 1;
    if (axisOf(baseView(sheet, r.dim.view), k) !== axis) continue;
    out.push(r.a[k], r.b[k]);
    if (r.dim.count) { const step = r.b[k] - r.a[k]; for (let j = 2; j <= r.dim.count; j++) out.push(r.a[k] + step * j); }
  }
  return out.sort((a, b) => a - b);
}

function coversSorted(sorted: readonly number[], x: number): boolean {
  const tol = 1e-6 * Math.max(1, Math.abs(x));
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < x - tol) lo = mid + 1; else hi = mid;
  }
  return lo < sorted.length && sorted[lo] <= x + tol;
}

type LinearDim = Extract<Resolved, { ok: true; kind: 'linear' }>;
interface IndexedEndpoint {
  pt: readonly number[];
  circle: ProjectedEdge['circle'];
  exactOwnerKey: string;
  patOwnerKey: string;
  locOwner: string | null;
  patterned: boolean;
}
interface CountedDimEntry {
  r: LinearDim;
  k: 0 | 1;
  aPatKey: string;
  bPatKey: string;
  aPt: readonly number[];
  bPt: readonly number[];
  aPatterned: boolean;
  bPatterned: boolean;
}
interface AxisIndex {
  dims: { r: LinearDim; k: 0 | 1; source: BrepProjection }[];
  byExactOwner: Map<string, IndexedEndpoint[]>;
  byLocOwner: Map<string, IndexedEndpoint[]>;
  byPatOwner: Map<string, IndexedEndpoint[]>;
  countedByRow: Map<string, CountedDimEntry[]>;
  countedByPat: Map<string, CountedDimEntry[]>;
}

const rowCellKey = (view: string, cell: number) => `${view}|${cell}`;

function buildAxisIndex(ctx: IssueContext, axis: string): AxisIndex {
  const dims: { r: LinearDim; k: 0 | 1; source: BrepProjection }[] = [];
  const byExactOwner = new Map<string, IndexedEndpoint[]>();
  const byLocOwner = new Map<string, IndexedEndpoint[]>();
  const byPatOwner = new Map<string, IndexedEndpoint[]>();
  const countedByRow = new Map<string, CountedDimEntry[]>();
  const countedByPat = new Map<string, CountedDimEntry[]>();
  const push = (map: Map<string, IndexedEndpoint[]>, key: string, ep: IndexedEndpoint) => {
    const list = map.get(key);
    if (list) list.push(ep); else map.set(key, [ep]);
  };
  for (const r of ctx.sheet.dimensions) {
    if (!r.ok || r.kind !== 'linear' || r.dim.orient === 'aligned') continue;
    const rk: 0 | 1 = r.dim.orient === 'horizontal' ? 0 : 1;
    if (axisOf(baseView(ctx.sheet, r.dim.view), rk) !== axis) continue;
    const source = projectionOf(ctx.views, ctx.sheet, r.dim.view);
    if (!source) continue;
    dims.push({ r, k: rk, source });
    const eps: (IndexedEndpoint | null)[] = [null, null];
    const dimPoints = [r.dim.a, r.dim.b] as const;
    for (let idx = 0; idx < 2; idx++) {
      const dp = dimPoints[idx];
      if (dp.at !== 'center') continue;
      const pt = resolvePoint(source, dp);
      if (!pt) continue;
      const circle = circleOf(source, dp.edge, pt);
      const exactOwnerKey = ownerKeyOf(dp.edge, false);
      const patOwnerKey = ownerKeyOf(dp.edge, true);
      const locOwner = ctx.locationOwner?.(dp.edge) ?? null;
      const patterned = PATTERN_RE.test(dp.edge);
      const ep: IndexedEndpoint = { pt, circle, exactOwnerKey, patOwnerKey, locOwner, patterned };
      eps[idx] = ep;
      if (circle && exactOwnerKey) push(byExactOwner, exactOwnerKey, ep);
      if (circle && locOwner) push(byLocOwner, locOwner, ep);
      if (patOwnerKey) push(byPatOwner, patOwnerKey, ep);
    }
    if (r.dim.count && eps[0] && eps[1]) {
      const entry: CountedDimEntry = {
        r, k: rk,
        aPatKey: eps[0].patOwnerKey, bPatKey: eps[1].patOwnerKey,
        aPt: eps[0].pt, bPt: eps[1].pt,
        aPatterned: eps[0].patterned, bPatterned: eps[1].patterned,
      };
      if (Math.abs(r.a[1 - rk] - r.b[1 - rk]) <= SAME) {
        const cell = Math.floor(r.a[1 - rk] * 10);
        const rkKey = rowCellKey(r.dim.view, cell);
        const list = countedByRow.get(rkKey);
        if (list) list.push(entry); else countedByRow.set(rkKey, [entry]);
      }
      if (entry.aPatKey && entry.aPatKey === entry.bPatKey) {
        const list = countedByPat.get(entry.aPatKey);
        if (list) list.push(entry); else countedByPat.set(entry.aPatKey, [entry]);
      }
    }
  }
  return { dims, byExactOwner, byLocOwner, byPatOwner, countedByRow, countedByPat };
}

function countedStepCovers(r: LinearDim, k: 0 | 1, targetCoord: number): boolean {
  const count = r.dim.count!;
  if (count < 2) return false;
  const start = r.a[k], step = r.b[k] - start;
  const tol = 1e-6 * Math.max(1, Math.abs(targetCoord));
  if (Math.abs(step) > Math.max(SAME, 10 * tol) && count > 8) {
    const j = Math.round((targetCoord - start) / step);
    return j >= 2 && j <= count && Math.abs(start + step * j - targetCoord) <= tol;
  }
  for (let j = 2; j <= count; j++) if (Math.abs(start + step * j - targetCoord) <= tol) return true;
  return false;
}

function centerTargetLocated(ctx: IssueContext, idx: AxisIndex, target: DimPoint, view: ViewId, at: XY, k: 0 | 1, axis: string): boolean {
  const pr = ctx.views[view];
  const bp = resolvePoint(pr, target);
  if (bp) {
    const bc = circleOf(pr, target.edge, bp);
    const exactKey = ownerKeyOf(target.edge, false);
    const locOwner = ctx.locationOwner?.(target.edge) ?? null;
    const patKey = ownerKeyOf(target.edge, true);
    const targetPatterned = PATTERN_RE.test(target.edge);
    const ak = axis === 'X' ? 0 : axis === 'Y' ? 1 : 2;
    if (bc && exactKey) {
      const list = idx.byExactOwner.get(exactKey);
      if (list) for (const ep of list) if (ep.circle && coaxialCircles(ep.circle, bc)) return true;
    }
    if (bc && locOwner) {
      const list = idx.byLocOwner.get(locOwner);
      if (list) for (const ep of list) if (ep.circle && coaxialCircles(ep.circle, bc)) return true;
    }
    if (patKey) {
      const list = idx.byPatOwner.get(patKey);
      if (list) for (const ep of list) {
        if ((ep.patterned || targetPatterned) && Math.abs(ep.pt[ak] - bp[ak]) <= SAME) return true;
      }
    }
    const rowCell = Math.floor(at[1 - k] * 10);
    for (let dc = -1; dc <= 1; dc++) {
      const list = idx.countedByRow.get(rowCellKey(view, rowCell + dc));
      if (!list) continue;
      for (const c of list) {
        if (Math.abs(c.r.a[1 - k] - at[1 - k]) <= SAME && Math.abs(c.r.b[1 - k] - at[1 - k]) <= SAME && countedStepCovers(c.r, k, at[k])) return true;
      }
    }
    if (patKey) {
      const list = idx.countedByPat.get(patKey);
      if (list) for (const c of list) {
        if (c.r.dim.view === view && (c.aPatterned || targetPatterned) && (c.bPatterned || targetPatterned) && countedStepCovers(c.r, c.k, at[k])) return true;
      }
    }
  }
  return false;
}

function targetLocated(ctx: IssueContext, idx: AxisIndex, target: DimPoint, view: ViewId, at: XY, k: 0 | 1): boolean {
  const axis = axisOf(view, k);
  if (target.at === 'center') return centerTargetLocated(ctx, idx, target, view, at, k, axis);
  const pr = ctx.views[view];
  for (const { r, k: rk, source } of idx.dims) {
    if (samePointDependency(r.dim.a, source, target, pr, axis, ctx.locationOwner) || samePointDependency(r.dim.b, source, target, pr, axis, ctx.locationOwner)) return true;
    if (r.dim.count && r.dim.view === view && r.dim.a.at === 'center' && r.dim.b.at === 'center') {
      const row = Math.abs(r.a[1 - rk] - at[1 - rk]) <= SAME && Math.abs(r.b[1 - rk] - at[1 - rk]) <= SAME;
      const pattern = samePointDependency(r.dim.a, source, target, pr, axis, ctx.locationOwner, true) && samePointDependency(r.dim.b, source, target, pr, axis, ctx.locationOwner, true);
      if (!row && !pattern) continue;
      if (countedStepCovers(r, rk, at[k])) return true;
    }
  }
  return false;
}

function holeLocated(ctx: IssueContext, axisIdx: Record<string, AxisIndex>, h: Hole, ring: Extract<Resolved, { ok: true; kind: 'pcd' }> | undefined, at: XY, k: 0 | 1, holeByViewCell: Map<string, Hole[]>): boolean {
  const axis = axisOf(h.view, k), idx = axisIdx[axis] ??= buildAxisIndex(ctx, axis);
  if (!ring) return targetLocated(ctx, idx, h.ref, h.view, at, k);
  const first = ring.dim.ring[0];
  if (first && targetLocated(ctx, idx, { edge: first.edge, near: first.near, at: 'pcd', ring: ring.dim.ring }, h.view, at, k)) return true;
  const cx = Math.floor(at[0] * 10), cy = Math.floor(at[1] * 10);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    const bucket = holeByViewCell.get(`${h.view}|${cx + dx}|${cy + dy}`);
    if (!bucket) continue;
    for (const other of bucket) if (Math.abs(other.at[0] - at[0]) <= SAME && Math.abs(other.at[1] - at[1]) <= SAME && targetLocated(ctx, idx, other.ref, h.view, at, k)) return true;
  }
  return false;
}

export function coverage(ctx: IssueContext): DrawingIssue[] {
  const { views, sheet } = ctx, out: DrawingIssue[] = [], auto: DrawingFix = { kind: 'auto-dimension' };
  const along: Record<string, number[]> = {};
  const given = (axis: string) => along[axis] ??= givenAlong(sheet, axis);
  const holes = holesOf(views, ctx.callout, ctx.locationOwner);
  const sizes = sheet.dimensions.filter((r): r is Extract<Resolved, { ok: true; kind: 'diameter' | 'radius' }> => r.ok && (r.kind === 'diameter' || r.kind === 'radius'));
  const kindOf = (callout: string | null, radius: number) => (callout ?? `Ø${round(2 * radius)}`).replace(/^\d+× /, '');
  const sizeByCell = new Map<string, typeof sizes>();
  const countedKinds = new Set<string>();
  for (const r of sizes) {
    const k = `${r.dim.view}|${Math.floor(r.center[0] * 10)}|${Math.floor(r.center[1] * 10)}`;
    const list = sizeByCell.get(k);
    if (list) list.push(r); else sizeByCell.set(k, [r]);
    if (r.dim.count) countedKinds.add(`${kindOf(ctx.callout.holeKind?.(r.dim.edge) ?? ctx.callout(r.dim.edge), r.radius)}|${round(r.radius)}`);
  }
  const rings = sheet.dimensions.filter((r): r is Extract<Resolved, { ok: true; kind: 'pcd' }> => r.ok && r.kind === 'pcd');
  const ringByCell = new Map<string, typeof rings>();
  for (const r of rings) for (const m of r.members) {
    const k = `${r.dim.view}|${Math.floor(m[0] * 10)}|${Math.floor(m[1] * 10)}`;
    const list = ringByCell.get(k);
    if (list) list.push(r); else ringByCell.set(k, [r]);
  }
  const holeByViewCell = new Map<string, Hole[]>();
  if (rings.length) for (const h of holes) {
    const k = `${h.view}|${Math.floor(h.at[0] * 10)}|${Math.floor(h.at[1] * 10)}`;
    const list = holeByViewCell.get(k);
    if (list) list.push(h); else holeByViewCell.set(k, [h]);
  }
  const axisIdx: Record<string, AxisIndex> = {};
  let unsized = 0, unlocated = 0; const where: ViewId[] = [];
  const hiddenOwners = new Map<ViewId, number>();
  const outlineOf = new Map<ViewId, XY>();
  for (const h of holes) {
    const pr = views[h.view];
    const tol = Math.max(SAME, OUTLINE_REL * 2 * h.radius);
    if (Math.abs(2 * h.radius - (pr.max[0] - pr.min[0])) <= tol && Math.abs(2 * h.radius - (pr.max[1] - pr.min[1])) <= tol) outlineOf.set(h.view, h.at);
  }
  for (const h of holes) {
    if (ctx.layout.views[h.view].hidden) { hiddenOwners.set(h.view, (hiddenOwners.get(h.view) ?? 0) + 1); continue; }
    const cx = Math.floor(h.at[0] * 10), cy = Math.floor(h.at[1] * 10);
    let own = false, inCallout = false;
    for (let dx = -1; dx <= 1 && (!own || !inCallout); dx++) for (let dy = -1; dy <= 1 && (!own || !inCallout); dy++) {
      const bucket = sizeByCell.get(`${h.view}|${cx + dx}|${cy + dy}`);
      if (!bucket) continue;
      for (const r of bucket) {
        if (Math.abs(r.center[0] - h.at[0]) <= SAME && Math.abs(r.center[1] - h.at[1]) <= SAME) {
          if (Math.abs(r.radius - h.radius) <= SAME) own = true;
          else if (r.radius < h.radius && /CBORE|CSK/.test(r.text)) inCallout = true;
        }
      }
    }
    const ofKind = countedKinds.size > 0 && countedKinds.has(`${kindOf(ctx.callout.holeKind?.(h.edge.name) ?? h.callout, h.radius)}|${round(h.radius)}`);
    if (!own && !ofKind && !inCallout) { unsized++; where.push(h.view); }
    const pr = views[h.view];
    let ring: Extract<Resolved, { ok: true; kind: 'pcd' }> | undefined;
    if (rings.length) {
      for (let dx = -1; dx <= 1 && !ring; dx++) for (let dy = -1; dy <= 1 && !ring; dy++) {
        const bucket = ringByCell.get(`${h.view}|${cx + dx}|${cy + dy}`);
        if (!bucket) continue;
        for (const r of bucket) if (r.members.some(m => Math.abs(m[0] - h.at[0]) <= SAME && Math.abs(m[1] - h.at[1]) <= SAME)) { ring = r; break; }
      }
    }
    const at = ring ? ring.center : h.at, roundOutline = outlineOf.get(h.view);
    if (roundOutline && Math.abs(roundOutline[0] - at[0]) <= SAME && Math.abs(roundOutline[1] - at[1]) <= SAME) continue;
    for (const k of [0, 1] as const) {
      if (Math.abs(at[k] - pr.min[k]) <= SAME || Math.abs(at[k] - pr.max[k]) <= SAME) continue;
      if (!holeLocated(ctx, axisIdx, h, ring, at, k, holeByViewCell)) { unlocated++; where.push(h.view); break; }
    }
  }
  for (const [view, n] of hiddenOwners) out.push({ code: 'VIEW_NEEDED', severity: 'warning', message: `${n} hole${n > 1 ? 's show' : ' shows'} round only in the ${view} view, which is not shown.`, view, fix: { kind: 'show-view', view } });
  if (unsized) out.push({ code: 'HOLE_SIZE_MISSING', severity: 'warning', message: `${unsized} hole${unsized > 1 ? 's have' : ' has'} no size on the drawing.`, view: where[0], fix: auto });
  if (unlocated) out.push({ code: 'HOLE_NOT_LOCATED', severity: 'warning', message: `${unlocated} hole${unlocated > 1 ? 's are' : ' is'} not located (a position across or up is missing).`, view: where[0], fix: auto });
  let steps = 0;
  for (const [view, ks] of [['top', [0, 1]], ['front', [1]]] as const) {
    const pr: BrepProjection = views[view];
    for (const k of ks) {
      const xs = levels(pr, k).map(m => m.x).filter(x => x > pr.min[k] + SAME && x < pr.max[k] - SAME);
      const distinct = xs.sort((a, b) => a - b).filter((x, i) => !i || x - xs[i - 1] > SAME);
      const g = given(axisOf(view, k));
      steps += distinct.filter(x => !coversSorted(g, x)).length;
    }
  }
  if (steps) out.push({ code: 'STEP_NOT_LOCATED', severity: 'warning', message: `${steps} step${steps > 1 ? 's are' : ' is'} not located (an inner edge’s position is missing).`, fix: auto });
  const missing: string[] = [];
  for (const [axis, label] of [['X', 'width'], ['Z', 'height'], ['Y', 'depth']] as const) {
    const has = ORTHO.some(view => ([0, 1] as const).some(k => {
      if (axisOf(view, k) !== axis) return false;
      const pr = views[view], ext = k === 0 ? pr.max[0] - pr.min[0] : pr.max[1] - pr.min[1];
      return sheet.dimensions.some(r => r.ok && r.kind === 'linear' && r.dim.view === view && r.dim.orient === (k === 0 ? 'horizontal' : 'vertical') && Math.abs(r.value - ext) <= 1e-6 * Math.max(1, ext));
    }));
    const roundOutline = ORTHO.some(view => sizes.some(r => r.dim.view === view && Math.abs(2 * r.radius - (views[view].max[0] - views[view].min[0])) <= 1e-6 * Math.max(1, 2 * r.radius)));
    if (!has && !roundOutline) missing.push(label);
  }
  if (missing.length) out.push({ code: 'OVERALL_MISSING', severity: 'warning', message: `The part’s overall ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not given.`, fix: auto });
  return out;
}
