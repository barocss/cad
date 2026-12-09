import {
  fromSheet,
  placementOf,
  sectionDepth,
  sectionsOf,
  toSheet,
  withSections,
  type DrawingDetail,
  type DrawingSection,
  type DrawingSettings,
  type DrawingViews,
  type Orientation,
  type SectionViewId,
  type Sheet,
  type SheetLayout,
  type ViewId,
  type ViewPlacement,
  type XY,
} from '@barocss/cad-model/drawing';

const CUT_SHOWN: Record<SectionViewId, readonly ViewId[]> = {
  front: ['top', 'right'],
  top: ['front', 'right'],
  right: ['front', 'top'],
};

export interface SectionCutHit {
  section: DrawingSection;
  showing: ViewId;
  across: boolean;
  k: 0 | 1 | 2;
  sign: 1 | -1;
}

export interface DetailCropHit {
  detail: DrawingDetail;
  placement: ViewPlacement;
}

function pointToSegmentDist(p: XY, a: XY, b: XY): number {
  const vx = b[0] - a[0], vy = b[1] - a[1];
  const l2 = vx * vx + vy * vy;
  if (l2 <= 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2));
  return Math.hypot(p[0] - (a[0] + t * vx), p[1] - (a[1] + t * vy));
}

/** Hit-test straight section cutting-plane lines in sheet mm. */
export function hitSectionCutLine(
  q: XY,
  layout: SheetLayout,
  views: DrawingViews,
  sections: readonly DrawingSection[],
  orientation: Orientation | undefined,
  tolMm = 5.5,
): SectionCutHit | null {
  let best: SectionCutHit | null = null;
  let bestDist = tolMm;
  for (const sec of sections) {
    if (sec.dir || sec.steps) continue;
    const { k, sign } = sectionDepth(sec.view, orientation);
    const showing = CUT_SHOWN[sec.view].find(id => !layout.views[id].hidden);
    if (!showing) continue;
    const w = layout.views[showing], pr = views[showing];
    if (!w || !pr) continue;
    const pad = 11 / w.scale, across = Math.abs(pr.up[k]) > 0.5, plane = sign * sec.at;
    const a = across
      ? toSheet(w, [pr.min[0] - pad, pr.up[k] * plane])
      : toSheet(w, [pr.right[k] * plane, pr.max[1] + pad]);
    const b = across
      ? toSheet(w, [pr.max[0] + pad, pr.up[k] * plane])
      : toSheet(w, [pr.right[k] * plane, pr.min[1] - pad]);
    const leg = 10;
    const perp: XY = across ? [0, leg] : [leg, 0];
    const dist = Math.min(
      pointToSegmentDist(q, a, b),
      pointToSegmentDist(q, [a[0] - perp[0], a[1] - perp[1]], [a[0] + perp[0], a[1] + perp[1]]),
      pointToSegmentDist(q, [b[0] - perp[0], b[1] - perp[1]], [b[0] + perp[0], b[1] + perp[1]]),
    );
    if (dist <= bestDist) {
      bestDist = dist;
      best = { section: sec, showing, across, k, sign };
    }
  }
  return best;
}

/** Map a sheet drag position to a clamped, snapped model-mm section cut coordinate `at`. */
export function sectionCutAtFromSheetPoint(
  q: XY,
  layout: SheetLayout,
  views: DrawingViews,
  hit: SectionCutHit,
  stepMm = 0.5,
): number {
  const w = layout.views[hit.showing], pr = views[hit.showing];
  const vm = fromSheet(w, q);
  const raw = hit.sign * (hit.across ? vm[1] * pr.up[hit.k] : vm[0] * pr.right[hit.k]);
  const v0 = hit.sign * (hit.across ? pr.min[1] * pr.up[hit.k] : pr.min[0] * pr.right[hit.k]);
  const v1 = hit.sign * (hit.across ? pr.max[1] * pr.up[hit.k] : pr.max[0] * pr.right[hit.k]);
  const lo = Math.min(v0, v1), hi = Math.max(v0, v1);
  const margin = Math.min(0.5, (hi - lo) * 0.05);
  const clamped = hi > lo + 2 * margin ? Math.min(hi - margin, Math.max(lo + margin, raw)) : (lo + hi) / 2;
  const snapped = stepMm > 0 ? Math.round(clamped / stepMm) * stepMm : clamped;
  return snapped === 0 ? 0 : Math.round(snapped * 1000) / 1000;
}

/** Commit a dragged section cut coordinate by section ID (works for both legacy `settings.section` and `settings.sections`). */
export function commitSectionCutDrag(settings: DrawingSettings, sectionId: string, at: number): DrawingSettings {
  const list = sectionsOf(settings);
  const current = list.find(y => y.id === sectionId);
  if (!current || current.at === at) return settings;
  return withSections(settings, list.map(y => y === current ? { ...y, at } : y));
}

/** Hit-test detail crop circles or rectangles on their parent views in sheet mm. */
export function hitDetailCrop(
  q: XY,
  layout: SheetLayout,
  sheet: Pick<Sheet, 'sections' | 'details'> | null | undefined,
  details: readonly DrawingDetail[],
  tolMm = 3.5,
): DetailCropHit | null {
  let best: DetailCropHit | null = null;
  let bestScore = Infinity;
  for (const detail of details) {
    const pl = placementOf(layout, sheet ?? undefined, detail.view);
    if (!pl) continue;
    const c = toSheet(pl, detail.center);
    if (detail.shape === 'rect') {
      const hw = ((detail.width ?? detail.radius * 2) * pl.scale) / 2;
      const hh = ((detail.height ?? detail.radius * 2) * pl.scale) / 2;
      const dx = Math.abs(q[0] - c[0]), dy = Math.abs(q[1] - c[1]);
      if (dx <= hw + tolMm && dy <= hh + tolMm) {
        const edgeDist = Math.abs(Math.max(dx - hw, dy - hh));
        if (edgeDist < bestScore) { bestScore = edgeDist; best = { detail, placement: pl }; }
      }
    } else {
      const r = detail.radius * pl.scale;
      const dist = Math.hypot(q[0] - c[0], q[1] - c[1]);
      if (dist <= r + tolMm) {
        const edgeDist = Math.abs(dist - r);
        if (edgeDist < bestScore) { bestScore = edgeDist; best = { detail, placement: pl }; }
      }
    }
  }
  return best;
}

/** Map a sheet drag delta to a new model-mm detail crop center, preserving exact start on zero movement. */
export function detailCropCenterFromDrag(
  initialCenter: XY,
  initialPointer: XY,
  pointer: XY,
  placement: ViewPlacement,
): XY {
  if (pointer[0] === initialPointer[0] && pointer[1] === initialPointer[1]) return initialCenter;
  const m0 = fromSheet(placement, initialPointer);
  const m1 = fromSheet(placement, pointer);
  return [
    Math.round((initialCenter[0] + m1[0] - m0[0]) * 100) / 100 + 0,
    Math.round((initialCenter[1] + m1[1] - m0[1]) * 100) / 100 + 0,
  ];
}
