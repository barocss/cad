// Diagnostic rules for duplicate dimensions and drawing coverage (holes, steps, overall extents).
import type { BrepProjection } from '@barocss/cad';
import { axisOf, holesOf, levels, type Hole } from './auto';
import { baseView, ORTHO, SAME, twice, type DrawingFix, type DrawingIssue, type IssueContext } from './collision2d';
import type { Resolved } from './dimensions';
import { sameLinearDependency, samePointDependency } from './measurement';
import { projectionOf, type Sheet } from './sheetTypes';
import type { DimPoint, ViewId, XY } from './types';

const round = (v: number) => Math.round(v / SAME) * SAME;
const covers = (xs: readonly number[], x: number) => xs.some(y => Math.abs(y - x) <= 1e-6 * Math.max(1, Math.abs(x)));
const OUTLINE_REL = 1e-4;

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
  return out;
}

function targetLocated(ctx: IssueContext, target: DimPoint, view: ViewId, at: XY, k: 0 | 1): boolean {
  const axis = axisOf(view, k), pr = ctx.views[view];
  for (const r of ctx.sheet.dimensions) {
    if (!r.ok || r.kind !== 'linear' || r.dim.orient === 'aligned') continue;
    const rk = r.dim.orient === 'horizontal' ? 0 : 1;
    if (axisOf(baseView(ctx.sheet, r.dim.view), rk) !== axis) continue;
    const source = projectionOf(ctx.views, ctx.sheet, r.dim.view); if (!source) continue;
    if (samePointDependency(r.dim.a, source, target, pr, axis, ctx.locationOwner) || samePointDependency(r.dim.b, source, target, pr, axis, ctx.locationOwner)) return true;
    if (r.dim.count && r.dim.view === view && r.dim.a.at === 'center' && r.dim.b.at === 'center') {
      const row = Math.abs(r.a[1 - k] - at[1 - k]) <= SAME && Math.abs(r.b[1 - k] - at[1 - k]) <= SAME;
      const pattern = samePointDependency(r.dim.a, source, target, pr, axis, ctx.locationOwner, true) && samePointDependency(r.dim.b, source, target, pr, axis, ctx.locationOwner, true);
      if (!row && !pattern) continue;
      const step = r.b[k] - r.a[k];
      for (let j = 2; j <= r.dim.count; j++) if (covers([r.a[k] + step * j], at[k])) return true;
    }
  }
  return false;
}

function holeLocated(ctx: IssueContext, h: Hole, ring: Extract<Resolved, { ok: true; kind: 'pcd' }> | undefined, at: XY, k: 0 | 1, holes: readonly Hole[]): boolean {
  if (!ring) return targetLocated(ctx, h.ref, h.view, at, k);
  const first = ring.dim.ring[0];
  if (first && targetLocated(ctx, { edge: first.edge, near: first.near, at: 'pcd', ring: ring.dim.ring }, h.view, at, k)) return true;
  for (const other of holes) if (other.view === h.view && Math.abs(other.at[0] - at[0]) <= SAME && Math.abs(other.at[1] - at[1]) <= SAME && targetLocated(ctx, other.ref, h.view, at, k)) return true;
  return false;
}

export function coverage(ctx: IssueContext): DrawingIssue[] {
  const { views, sheet } = ctx, out: DrawingIssue[] = [], auto: DrawingFix = { kind: 'auto-dimension' };
  const along: Record<string, number[]> = {};
  const given = (axis: string) => along[axis] ??= givenAlong(sheet, axis);
  const holes = holesOf(views, ctx.callout, ctx.locationOwner);
  const sizes = sheet.dimensions.filter((r): r is Extract<Resolved, { ok: true; kind: 'diameter' | 'radius' }> => r.ok && (r.kind === 'diameter' || r.kind === 'radius'));
  const kindOf = (callout: string | null, radius: number) => (callout ?? `Ø${round(2 * radius)}`).replace(/^\d+× /, '');
  let unsized = 0, unlocated = 0; const where: ViewId[] = [];
  const rings = sheet.dimensions.filter((r): r is Extract<Resolved, { ok: true; kind: 'pcd' }> => r.ok && r.kind === 'pcd');
  const hiddenOwners = new Map<ViewId, number>();
  const outlineOf = new Map<ViewId, XY>();
  for (const h of holes) {
    const pr = views[h.view];
    const tol = Math.max(SAME, OUTLINE_REL * 2 * h.radius);
    if (Math.abs(2 * h.radius - (pr.max[0] - pr.min[0])) <= tol && Math.abs(2 * h.radius - (pr.max[1] - pr.min[1])) <= tol) outlineOf.set(h.view, h.at);
  }
  for (const h of holes) {
    if (ctx.layout.views[h.view].hidden) { hiddenOwners.set(h.view, (hiddenOwners.get(h.view) ?? 0) + 1); continue; }
    const own = sizes.some(r => r.dim.view === h.view && Math.abs(r.center[0] - h.at[0]) <= SAME && Math.abs(r.center[1] - h.at[1]) <= SAME && Math.abs(r.radius - h.radius) <= SAME);
    const ofKind = sizes.some(r => r.dim.count && Math.abs(r.radius - h.radius) <= SAME && kindOf(ctx.callout.holeKind?.(r.dim.edge) ?? ctx.callout(r.dim.edge), r.radius) === kindOf(ctx.callout.holeKind?.(h.edge.name) ?? h.callout, h.radius));
    const inCallout = sizes.some(r => r.dim.view === h.view && Math.abs(r.center[0] - h.at[0]) <= SAME && Math.abs(r.center[1] - h.at[1]) <= SAME && r.radius < h.radius && /CBORE|CSK/.test(r.text));
    if (!own && !ofKind && !inCallout) { unsized++; where.push(h.view); }
    const pr = views[h.view];
    const ring = rings.find(r => r.dim.view === h.view && r.members.some(m => Math.abs(m[0] - h.at[0]) <= SAME && Math.abs(m[1] - h.at[1]) <= SAME));
    const at = ring ? ring.center : h.at, roundOutline = outlineOf.get(h.view);
    if (roundOutline && Math.abs(roundOutline[0] - at[0]) <= SAME && Math.abs(roundOutline[1] - at[1]) <= SAME) continue;
    for (const k of [0, 1] as const) {
      if (Math.abs(at[k] - pr.min[k]) <= SAME || Math.abs(at[k] - pr.max[k]) <= SAME) continue;
      if (!holeLocated(ctx, h, ring, at, k, holes)) { unlocated++; where.push(h.view); break; }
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
      steps += distinct.filter(x => !covers(given(axisOf(view, k)), x)).length;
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
