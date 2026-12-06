// Feature- and annotation-anchor-aware break preview & revision-guarded apply (#1670 / #783).
import type { BrepProjection, ProjectedCurve } from '@barocss/cad';
import type { DrawingBreak, DrawingSettings, DrawingViews } from './types';
import {
  BREAK_AXES,
  breaksMeet,
  partSpan,
  previewDrawingBreakInterval,
  viewBreaksOf,
  type BreakIntervalPreviewResult,
  type ProtectedBreakInterval,
} from './breaks';
import { resolveDimension } from './dimensions';
import { toSheet, type SheetLayout } from './views';

export type OrthoViewId = 'front' | 'top' | 'right';
const ORTHO_VIEWS: readonly OrthoViewId[] = ['front', 'top', 'right'];
const AXIS_INDEX = { x: 0, y: 1, z: 2 } as const;

export interface FeatureSafeBreakOptions {
  readonly axis?: DrawingBreak['axis'];
  /** Revision tag pinned at preview time so Apply can fail closed if the model or drawing changed. */
  readonly revision?: string;
  /** Clearance margin (mm) around projected features and annotation anchors. Default 8 mm (clamped to <= 10% of part span). */
  readonly marginMM?: number;
  /** End margin (mm) preserved at both ends of the part. Default min(12, 8% of part span). */
  readonly endMarginMM?: number;
  /** Minimum usable break span (mm). Default min(20, 10% of part span). */
  readonly minLengthMM?: number;
  /** Optional inward rounding step (mm). Pass `0` for full unrounded double precision. Default `1` when span >= 40 mm, else `0.1`. */
  readonly roundStepMM?: number;
}

export interface FeatureSafeBreakProposal extends BreakIntervalPreviewResult {
  readonly revision?: string;
  readonly viewsConsidered: readonly OrthoViewId[];
  readonly protectedFeatures: readonly ProtectedBreakInterval[];
}

export interface BreakPreviewSheetBand {
  readonly view: OrthoViewId;
  readonly viewAxis: 0 | 1;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly label: string;
}

function viewAxisMapping(pr: Pick<BrepProjection, 'right' | 'up'>, axis: DrawingBreak['axis']): { viewAxis: 0 | 1; sign: number } | null {
  const k = AXIS_INDEX[axis];
  const across = Math.abs(pr.right[k]) > 0.5;
  const up = Math.abs(pr.up[k]) > 0.5;
  if (!across && !up) return null;
  const viewAxis: 0 | 1 = across ? 0 : 1;
  const sign = Math.sign(viewAxis === 0 ? pr.right[k] : pr.up[k]) || 1;
  return { viewAxis, sign };
}

function arcExtentAlongAxis(
  c: Extract<ProjectedCurve, { kind: 'arc' }>,
  axis: 0 | 1,
): [number, number] {
  const loT = Math.min(c.t0, c.t1);
  const hiT = Math.max(c.t0, c.t1);
  const evalAt = (t: number) => c.center[axis] + c.u[axis] * Math.cos(t) + c.v[axis] * Math.sin(t);
  let min = Math.min(evalAt(loT), evalAt(hiT));
  let max = Math.max(evalAt(loT), evalAt(hiT));
  const A = c.u[axis];
  const B = c.v[axis];
  if (Math.hypot(A, B) > 1e-12) {
    const base = Math.atan2(B, A);
    for (const offset of [0, Math.PI]) {
      const startK = Math.ceil((loT - (base + offset)) / (2 * Math.PI));
      for (let k = startK; ; k++) {
        const t = base + offset + 2 * Math.PI * k;
        if (t > hiT) break;
        if (t >= loT) {
          const v = evalAt(t);
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
    }
  }
  return [min, max];
}

function collectViewProtectedIntervals(
  viewId: OrthoViewId,
  pr: BrepProjection,
  axis: DrawingBreak['axis'],
  out: ProtectedBreakInterval[],
): void {
  const map = viewAxisMapping(pr, axis);
  if (!map) return;
  const { viewAxis, sign } = map;
  const otherAxis: 0 | 1 = viewAxis === 0 ? 1 : 0;
  const k = AXIS_INDEX[axis];
  const toModel = (w: number) => sign * w;

  for (const edge of pr.edges) {
    // 1. Exact circular rim / hole extents (both visible and hidden).
    if (edge.circle) {
      const nk = Math.max(-1, Math.min(1, edge.circle.normal[k]));
      const delta = edge.circle.radius * Math.sqrt(Math.max(0, 1 - nk * nk));
      const ck = edge.circle.center[k];
      out.push({ from: ck - delta, to: ck + delta, source: `${viewId}:circle:${edge.name}` });
    }

    // 2. Transverse cylindrical holes/bosses whose axis is not parallel to the break axis.
    if (edge.cylinder && Math.abs(edge.cylinder.axis[k]) < 0.99) {
      const c = edge.cylinder.origin[k];
      const r = edge.cylinder.radius;
      out.push({ from: c - r, to: c + r, source: `${viewId}:cylinder:${edge.name}` });
    }

    // 3. Projected pieces (visible & hidden): protect curves, slanted/transverse edges, and endpoints of axial runs
    // without letting uniform straight stock silhouette edges exclude the entire shaft.
    for (const piece of edge.pieces) {
      const curve = piece.curve;
      if (curve.kind === 'arc') {
        const [w0, w1] = arcExtentAlongAxis(curve, viewAxis);
        const m0 = toModel(w0);
        const m1 = toModel(w1);
        out.push({ from: Math.min(m0, m1), to: Math.max(m0, m1), source: `${viewId}:arc:${edge.name}` });
      } else if (curve.kind === 'polyline') {
        if (!curve.points.length) continue;
        let lo = Infinity;
        let hi = -Infinity;
        for (const p of curve.points) {
          const m = toModel(p[viewAxis]);
          if (m < lo) lo = m;
          if (m > hi) hi = m;
        }
        if (Number.isFinite(lo) && Number.isFinite(hi)) {
          out.push({ from: lo, to: hi, source: `${viewId}:curve:${edge.name}` });
        }
      } else {
        const mA = toModel(curve.a[viewAxis]);
        const mB = toModel(curve.b[viewAxis]);
        const transverseSpan = Math.abs(curve.b[otherAxis] - curve.a[otherAxis]);
        if (transverseSpan <= 1e-4) {
          // Axial straight line (e.g. uniform stock edge or step run): protect transition endpoints only.
          out.push({ from: mA, to: mA, source: `${viewId}:end:${edge.name}` });
          out.push({ from: mB, to: mB, source: `${viewId}:end:${edge.name}` });
        } else {
          // Transverse or slanted edge (shoulder, hidden hole wall, chamfer, notch): protect its full axial span.
          out.push({ from: Math.min(mA, mB), to: Math.max(mA, mB), source: `${viewId}:feature:${edge.name}` });
        }
      }
    }
  }
}

function collectAnnotationAnchors(
  views: DrawingViews,
  settings: DrawingSettings,
  viewsConsidered: readonly OrthoViewId[],
  axis: DrawingBreak['axis'],
  out: ProtectedBreakInterval[],
): void {
  const consideredSet = new Set<string>(viewsConsidered);
  const pushViewCoord = (viewId: OrthoViewId, w: number, source: string) => {
    const map = viewAxisMapping(views[viewId], axis);
    if (!map || !Number.isFinite(w)) return;
    const m = map.sign * w;
    out.push({ from: m, to: m, source });
  };
  const pushViewSpan = (viewId: OrthoViewId, w0: number, w1: number, source: string) => {
    const map = viewAxisMapping(views[viewId], axis);
    if (!map || !Number.isFinite(w0) || !Number.isFinite(w1)) return;
    const m0 = map.sign * w0;
    const m1 = map.sign * w1;
    out.push({ from: Math.min(m0, m1), to: Math.max(m0, m1), source });
  };

  for (const dim of settings.dimensions ?? []) {
    if (!consideredSet.has(dim.view)) continue;
    const viewId = dim.view as OrthoViewId;
    const map = viewAxisMapping(views[viewId], axis);
    if (!map) continue;
    const r = resolveDimension(views, dim, undefined, !!settings.hiddenLines);
    if (!r.ok) continue;
    if (r.kind === 'linear') {
      pushViewCoord(viewId, r.a[map.viewAxis], `dim:${dim.id}:a`);
      pushViewCoord(viewId, r.b[map.viewAxis], `dim:${dim.id}:b`);
    } else if (r.kind === 'diameter' || r.kind === 'radius' || r.kind === 'pcd') {
      const c = r.center[map.viewAxis];
      pushViewSpan(viewId, c - r.radius, c + r.radius, `dim:${dim.id}`);
    } else if (r.kind === 'angle') {
      pushViewCoord(viewId, r.vertex[map.viewAxis], `dim:${dim.id}:vertex`);
      pushViewCoord(viewId, r.ends[0][map.viewAxis], `dim:${dim.id}:end0`);
      pushViewCoord(viewId, r.ends[1][map.viewAxis], `dim:${dim.id}:end1`);
    } else if (r.kind === 'circle-separation') {
      pushViewCoord(viewId, r.pointA[map.viewAxis], `dim:${dim.id}:a`);
      pushViewCoord(viewId, r.pointB[map.viewAxis], `dim:${dim.id}:b`);
      pushViewSpan(viewId, r.centerA[map.viewAxis] - r.radiusA, r.centerA[map.viewAxis] + r.radiusA, `dim:${dim.id}:ca`);
      pushViewSpan(viewId, r.centerB[map.viewAxis] - r.radiusB, r.centerB[map.viewAxis] + r.radiusB, `dim:${dim.id}:cb`);
    } else if (r.kind === 'chamfer') {
      pushViewCoord(viewId, r.ends[0][map.viewAxis], `dim:${dim.id}:end0`);
      pushViewCoord(viewId, r.ends[1][map.viewAxis], `dim:${dim.id}:end1`);
    }
  }

  for (const ord of settings.ordinateGroups ?? []) {
    if (!consideredSet.has(ord.view)) continue;
    const viewId = ord.view as OrthoViewId;
    const map = viewAxisMapping(views[viewId], axis);
    if (!map) continue;
    if (ord.origin && 'near' in ord.origin && Array.isArray(ord.origin.near)) {
      const k = AXIS_INDEX[axis];
      const m = ord.origin.near[k];
      if (Number.isFinite(m)) out.push({ from: m, to: m, source: `ordinate:${ord.id}:origin` });
    }
  }
}

/**
 * Proposes a read-only model-axis break interval across visible orthographic views (Front/Top/Right)
 * that preserves projected features (visible and hidden hole rims, shoulders, curves) and resolved
 * annotation anchors without overwriting existing authored breaks.
 */
export function proposeFeatureSafeBreak(
  views: DrawingViews | null | undefined,
  settings: DrawingSettings,
  options: FeatureSafeBreakOptions = {},
): FeatureSafeBreakProposal {
  if (!views || !views.front || !views.top || !views.right) {
    return {
      valid: false,
      break: null,
      candidates: [],
      normalizedProtected: [],
      viewsConsidered: [],
      protectedFeatures: [],
      ...(options.revision !== undefined ? { revision: options.revision } : {}),
      reason: 'Orthographic views are not ready for break preview.',
    };
  }

  const visibleViews: OrthoViewId[] = settings.views?.length
    ? ORTHO_VIEWS.filter(v => settings.views!.includes(v))
    : [...ORTHO_VIEWS];

  let axis: DrawingBreak['axis'] | null = options.axis ?? null;
  let span: [number, number] | null = axis ? partSpan(views, axis) : null;
  if (!axis) {
    let bestLen = -1;
    for (const candidate of BREAK_AXES) {
      const s = partSpan(views, candidate);
      if (s && s[1] - s[0] > bestLen) {
        bestLen = s[1] - s[0];
        axis = candidate;
        span = s;
      }
    }
  }

  if (!axis || !span || !(span[1] > span[0])) {
    return {
      valid: false,
      break: null,
      candidates: [],
      normalizedProtected: [],
      viewsConsidered: [],
      protectedFeatures: [],
      ...(options.revision !== undefined ? { revision: options.revision } : {}),
      reason: 'Cannot determine a valid model-axis span from the orthographic views.',
    };
  }

  const viewsConsidered = visibleViews.filter(v => viewAxisMapping(views[v], axis!) !== null);
  if (viewsConsidered.length === 0) {
    return {
      valid: false,
      break: null,
      candidates: [],
      normalizedProtected: [],
      viewsConsidered: [],
      protectedFeatures: [],
      ...(options.revision !== undefined ? { revision: options.revision } : {}),
      reason: `No visible orthographic view shows axis ${axis.toUpperCase()}.`,
    };
  }

  const totalSpan = span[1] - span[0];
  const endMargin = options.endMarginMM ?? Math.min(12, totalSpan * 0.08);
  const marginMM = options.marginMM ?? Math.min(8, totalSpan * 0.1);
  const minLengthMM = options.minLengthMM ?? Math.min(20, totalSpan * 0.1);
  const roundStepMM = options.roundStepMM === 0
    ? undefined
    : (options.roundStepMM ?? (totalSpan >= 40 ? 1 : 0.1));

  const reqFrom = span[0] + endMargin;
  const reqTo = span[1] - endMargin;
  if (!(reqFrom < reqTo)) {
    return {
      valid: false,
      break: null,
      candidates: [],
      normalizedProtected: [],
      viewsConsidered,
      protectedFeatures: [],
      ...(options.revision !== undefined ? { revision: options.revision } : {}),
      reason: 'Part span is too short to insert a break.',
    };
  }

  const protectedFeatures: ProtectedBreakInterval[] = [];
  for (const v of viewsConsidered) {
    collectViewProtectedIntervals(v, views[v], axis, protectedFeatures);
  }
  collectAnnotationAnchors(views, settings, viewsConsidered, axis, protectedFeatures);
  for (const existing of settings.breaks ?? []) {
    if (existing.axis === axis) {
      protectedFeatures.push({ from: existing.from, to: existing.to, source: 'existing-break' });
    }
  }

  const solved = previewDrawingBreakInterval({
    axis,
    from: reqFrom,
    to: reqTo,
    protectedIntervals: protectedFeatures,
    marginMM,
    minLengthMM,
    ...(roundStepMM !== undefined ? { roundStepMM } : {}),
  });

  if (solved.valid && solved.break && (settings.breaks ?? []).some(o => breaksMeet(o, solved.break!))) {
    return {
      valid: false,
      break: null,
      candidates: [],
      normalizedProtected: solved.normalizedProtected,
      viewsConsidered,
      protectedFeatures,
      ...(options.revision !== undefined ? { revision: options.revision } : {}),
      reason: `Proposed break along ${axis.toUpperCase()} would meet an existing break.`,
    };
  }

  return {
    ...solved,
    ...(options.revision !== undefined ? { revision: options.revision } : {}),
    viewsConsidered,
    protectedFeatures,
  };
}

/**
 * Applies a previously computed feature-safe break proposal to `settings`, failing closed if the
 * proposal is invalid, the drawing/model revision changed, or the interval overlaps an existing break.
 */
export function applyFeatureSafeBreakProposal(
  settings: DrawingSettings,
  proposal: FeatureSafeBreakProposal,
  currentRevision?: string,
): { readonly ok: true; readonly settings: DrawingSettings } | { readonly ok: false; readonly reason: string } {
  if (!proposal.valid || !proposal.break) {
    return { ok: false, reason: proposal.reason ?? 'No valid break proposal to apply.' };
  }
  if (proposal.revision !== undefined && currentRevision !== undefined && proposal.revision !== currentRevision) {
    return { ok: false, reason: 'Drawing or model revision changed since this break preview was computed. Re-run Suggest safe break.' };
  }
  const existing = settings.breaks ?? [];
  if (existing.some(o => breaksMeet(o, proposal.break!))) {
    return { ok: false, reason: `Proposed break along ${proposal.break.axis.toUpperCase()} overlaps an existing break.` };
  }
  return {
    ok: true,
    settings: { ...settings, breaks: [...existing, proposal.break] },
  };
}

/**
 * Projects a read-only break preview onto sheet coordinates for every visible orthographic view that
 * inherits the proposed model-axis break.
 */
export function breakPreviewBandsOnSheet(
  views: DrawingViews | null | undefined,
  layout: SheetLayout | null | undefined,
  proposal: FeatureSafeBreakProposal | null | undefined,
): BreakPreviewSheetBand[] {
  if (!views || !layout || !proposal?.valid || !proposal.break) return [];
  const bands: BreakPreviewSheetBand[] = [];
  const br = proposal.break;
  const label = `Preview ${br.axis.toUpperCase()}: ${br.from}–${br.to} mm`;
  for (const id of ORTHO_VIEWS) {
    const placed = layout.views[id];
    const pr = views[id];
    if (!placed || placed.hidden || !pr) continue;
    const vb = viewBreaksOf(pr, [br])[0];
    if (!vb) continue;
    if (vb.axis === 0) {
      const p0 = toSheet(placed, [vb.from, pr.min[1]]);
      const p1 = toSheet(placed, [vb.to, pr.max[1]]);
      const x0 = Math.min(p0[0], p1[0]);
      const x1 = Math.max(p0[0], p1[0]);
      const y0 = Math.min(placed.box[1], placed.box[3]);
      const y1 = Math.max(placed.box[1], placed.box[3]);
      if (x1 > x0) bands.push({ view: id, viewAxis: 0, x: x0, y: y0, width: x1 - x0, height: y1 - y0, label });
    } else {
      const p0 = toSheet(placed, [pr.min[0], vb.from]);
      const p1 = toSheet(placed, [pr.max[0], vb.to]);
      const x0 = Math.min(placed.box[0], placed.box[2]);
      const x1 = Math.max(placed.box[0], placed.box[2]);
      const y0 = Math.min(p0[1], p1[1]);
      const y1 = Math.max(p0[1], p1[1]);
      if (y1 > y0) bands.push({ view: id, viewAxis: 1, x: x0, y: y0, width: x1 - x0, height: y1 - y0, label });
    }
  }
  return bands;
}
