// 2D sheet layout packing for removed/revolved sections, detail views, and auto-placed/split tables.
import type { BrepProjection } from '@barocss/cad';
import {
  clipProjectionToDetail, clipRingsToDetail, detailHalfExtents, detailScale, isRectDetail,
  type DrawingDetail,
} from './detail';
import { centreMarks } from './centres';
import type { SheetFlatPatternInput, SheetFlatPatternMissing } from './flatPatternView';
import { resolveDimension, type Resolved } from './dimensions';
import { revisionTableContent } from './metadata';
import { revisionLocationSummaryMap } from './revisionMarkers';
import { dimensionMarks, withShownText } from './sheetDimensions';
import {
  basicBox, circleMark, curveMark, dot3, hatchGroups, markPoints, ordinaryTextHeight,
  type Mark, type MarkGroup, type Sheet, type SheetDetail, type SheetFlatPatternPlaced,
  type SheetSection, type SheetSectionPlaced,
} from './sheetTypes';
import { formatLength, presetFor, type LengthFormat, type StandardPreset } from './standard';
import { tableLayout, tableSize, type TableContent, type TableLayout } from './table';
import { textCorners } from './text';
import {
  ALL_VIEW_IDS, detailLetter, isDetailRef, isSectionRef, sameSection, sectionLetter, sectionsOf,
  type DetailRef, type DrawingSettings, type DrawingTable, type DrawingViews, type FlatPatternRef,
  type SectionRef, type SectionViewId, type TableCell, type ViewId, type XY,
} from './types';
import { SCALES, scaleLabel, toSheet, type SectionPlacement, type SheetLayout, type ViewPlacement } from './views';

export type Rect = [number, number, number, number];
const DETAIL_LABEL = 7, DETAIL_GAP = 4;

/** The view a revolved section is drawn on (DR-4). */
export const REVOLVED_ON: Record<SectionViewId, ViewId> = { front: 'top', top: 'front', right: 'front' };

export function revolvedPlacement(layout: SheetLayout, views: DrawingViews, sec: Pick<SheetSection, 'id' | 'view' | 'at' | 'projection'>): { placement: SectionPlacement; on: ViewId; along: XY } | null {
  const on = REVOLVED_ON[sec.view], W = layout.views[on], w = views[on], pr = sec.projection;
  if (W.hidden) return null;
  const d = [-pr.toward[0], -pr.toward[1], -pr.toward[2]], n2: XY = [dot3(d, w.right), dot3(d, w.up)];
  const lin = [dot3(pr.right, w.right) + dot3(pr.right, w.toward) * n2[0], dot3(pr.up, w.right) + dot3(pr.up, w.toward) * n2[0], dot3(pr.right, w.up) + dot3(pr.right, w.toward) * n2[1], dot3(pr.up, w.up) + dot3(pr.up, w.toward) * n2[1]];
  if (Math.abs(dot3(d, w.toward)) > 1e-9 || Math.abs(lin[0] - 1) > 1e-9 || Math.abs(lin[1]) > 1e-9 || Math.abs(lin[2]) > 1e-9 || Math.abs(lin[3] - 1) > 1e-9) return null;
  const tr = dot3(pr.right, w.toward), tu = dot3(pr.up, w.toward), lo = Math.min(tr * pr.min[0], tr * pr.max[0]) + Math.min(tu * pr.min[1], tu * pr.max[1]), hi = Math.max(tr * pr.min[0], tr * pr.max[0]) + Math.max(tu * pr.min[1], tu * pr.max[1]);
  const c = (lo + hi) / 2, shift: XY = [(sec.at - c) * n2[0], (sec.at - c) * n2[1]];
  const A: XY = [(pr.min[0] + pr.max[0]) / 2, (pr.min[1] + pr.max[1]) / 2], at = toSheet(W, [A[0] + shift[0], A[1] + shift[1]]), s = W.scale;
  const origin: XY = [at[0] - s * A[0], at[1] + s * A[1]];
  return { on, along: [-n2[1], n2[0]], placement: { id: 'section', section: sec.id, of: sec.view, scale: s, origin, box: [origin[0] + s * pr.min[0], origin[1] - s * pr.max[1], origin[0] + s * pr.max[0], origin[1] - s * pr.min[1]] } };
}

export function apartSections(layout: SheetLayout, views: DrawingViews, settings: DrawingSettings, before: readonly MarkGroup[], placedSections: readonly SheetSectionPlaced[], sections: readonly SheetSection[], cutting: ReadonlyMap<string, MarkGroup>, p: StandardPreset, callout?: (edge: string, diameter?: number, f?: LengthFormat) => string | null): { groups: MarkGroup[]; placed: SheetSectionPlaced[]; boxes: Rect[]; missing: NonNullable<Sheet['sectionsMissing']>; resolved: Map<string, Resolved> } {
  const groups: MarkGroup[] = [], placed: SheetSectionPlaced[] = [], boxes: Rect[] = [], missing: NonNullable<Sheet['sectionsMissing']> = [], resolved = new Map<string, Resolved>();
  const taken = takenOf(layout, [...before, ...cutting.values()], placedSections.map(x => x.placement.box));
  for (const s of sectionsOf(settings)) {
    if (!s.removed && !s.revolved) continue;
    if (settings.sheetContext?.lineOnly.includes(s.id)) { const line = cutting.get(s.id); if (line) groups.push(line); continue; }
    const sec = sections.find(x => sameSection(x, s)); if (!sec) continue;
    const pr = sec.projection, ref: SectionRef = `section:${s.id}`;
    let placement: SectionPlacement, on: ViewId | undefined, along: XY | null = null, k = layout.scale;
    if (s.removed) {
      k = s.removed.scale ?? layout.scale;
      const w = k * (pr.max[0] - pr.min[0]), h = k * (pr.max[1] - pr.min[1]);
      let at: XY | null = s.removed.at ?? null;
      if (!at) { const room = detailRoom(layout, taken, w, h + DETAIL_LABEL); if (room) at = [room[0] + w / 2, room[1] + h / 2]; }
      if (!at) { missing.push({ id: s.id, why: 'room' }); continue; }
      const cx = (pr.min[0] + pr.max[0]) / 2, cy = (pr.min[1] + pr.max[1]) / 2;
      placement = { id: 'section', section: s.id, of: s.view, scale: k, origin: [at[0] - k * cx, at[1] + k * cy], box: [at[0] - w / 2, at[1] - h / 2, at[0] + w / 2, at[1] + h / 2] };
    } else {
      const r = revolvedPlacement(layout, views, sec);
      if (!r) { missing.push({ id: s.id, why: 'view' }); continue; }
      placement = r.placement; on = r.on; along = r.along;
    }
    const marks: Mark[] = [];
    for (const e of pr.edges) for (const piece of e.pieces) if (piece.visible) marks.push(curveMark(placement, piece.curve, 'visible'));
    for (const g of hatchGroups(sec.rings, sec.ringBodies)) marks.push({ kind: 'hatch', rings: g.rings.map(r => r.map(q => toSheet(placement, q))), spacing: g.spacing, angle: g.angle, pen: 'thin' });
    if (along) {
      const A: XY = [(pr.min[0] + pr.max[0]) / 2, (pr.min[1] + pr.max[1]) / 2], reach = Math.max(Math.abs(along[0]) * (pr.max[0] - pr.min[0]), Math.abs(along[1]) * (pr.max[1] - pr.min[1])) / 2 + 3 / placement.scale;
      marks.push({ kind: 'line', a: toSheet(placement, [A[0] - reach * along[0], A[1] - reach * along[1]]), b: toSheet(placement, [A[0] + reach * along[0], A[1] + reach * along[1]]), pen: 'center' });
    }
    groups.push({ role: 'section', id: s.id, ...(on ? { view: on } : {}), marks });
    const cut = cutting.get(s.id); if (cut) groups.push(cut);
    placed.push({ id: s.id, view: s.view, placement, projection: pr, form: s.removed ? 'removed' : 'revolved', ...(on ? { on } : {}) });
    for (const d of settings.dimensions) if (d.view === ref) {
      const r = resolveDimension({ [ref]: pr }, d), shown = r.ok ? withShownText(r, callout, p) : r;
      resolved.set(d.id, shown);
      if (!shown.ok) continue;
      const dm = dimensionMarks(placement, shown, p); if (d.basic) dm.push(...basicBox(dm));
      groups.push({ role: 'dimension', id: d.id, view: ref, marks: dm });
    }
    if (!s.removed) continue;
    const [x0, , x1, y1] = placement.box;
    let below = y1;
    for (const g of groups) if (g.role === 'dimension' && g.view === ref) for (const m of g.marks) for (const q of markPoints(m)) if (q[0] >= x0 - 2 && q[0] <= x1 + 2 && q[1] > below) below = q[1];
    const from = settings.sheetContext?.sectionViewOnly.includes(s.id) ? settings.sheetContext.where[s.view] : undefined;
    groups.push({ role: 'label', marks: [{ kind: 'text', at: [(x0 + x1) / 2, below + DETAIL_LABEL], text: `SECTION ${s.id}–${s.id}${Math.abs(k - layout.scale) > 1e-12 ? ` (${scaleLabel(k)})` : ''}`, size: ordinaryTextHeight(p), anchor: 'middle' }, ...(from ? [{ kind: 'text' as const, at: [(x0 + x1) / 2, below + DETAIL_LABEL + 3.5] as XY, text: `FROM SHEET ${from}`, size: p.dimensionText === 'unidirectional' ? 3 : 2, anchor: 'middle' as const }] : [])] });
    const box: Rect = [placement.box[0], placement.box[1], placement.box[2], below + DETAIL_LABEL + (from ? 3.5 : 0)];
    taken.push(box); boxes.push(box);
  }
  return { groups, placed, boxes, missing, resolved };
}

const rectOutlineMark = (center: XY, hx: number, hy: number): Mark => ({
  kind: 'polyline',
  points: [
    [center[0] - hx, center[1] - hy],
    [center[0] + hx, center[1] - hy],
    [center[0] + hx, center[1] + hy],
    [center[0] - hx, center[1] + hy],
    [center[0] - hx, center[1] - hy],
  ],
  pen: 'thin',
});

export function detailGroups(layout: SheetLayout, views: DrawingViews, settings: DrawingSettings, before: readonly MarkGroup[], placedSections: NonNullable<Sheet['sections']>, sections: readonly SheetSection[], p: StandardPreset, callout?: (edge: string, diameter?: number, f?: LengthFormat) => string | null): { groups: MarkGroup[]; details: { detail: SheetDetail; box: Rect }[]; missing: NonNullable<Sheet['detailsMissing']>; resolved: Map<string, Resolved> } {
  const groups: MarkGroup[] = [], details: { detail: SheetDetail; box: Rect }[] = [], missing: NonNullable<Sheet['detailsMissing']> = [], resolved = new Map<string, Resolved>();
  const taken = takenOf(layout, before, placedSections.map(x => x.placement.box));
  const ctx = settings.sheetContext;
  for (const d of settings.details ?? []) {
    const viewOnly = !!ctx?.viewOnly.includes(d.id), circleOnly = !!ctx?.circleOnly.includes(d.id);
    const parent = viewOnly ? foreignParent(views, sections, d) : detailParent(layout, views, placedSections, sections, d);
    if (!parent) { missing.push({ id: d.id, why: 'parent' }); continue; }
    const [hx, hy] = detailHalfExtents(d);
    const isRect = isRectDetail(d);
    if (circleOnly) {
      const pc = toSheet(parent.placement, d.center), to = ctx!.where[`detail:${d.id}`];
      const phx = hx * parent.placement.scale, phy = hy * parent.placement.scale;
      const at: XY = isRect ? [pc[0] + phx + 1, pc[1] - phy - 1] : [pc[0] + phx * Math.SQRT1_2 + 1, pc[1] - phy * Math.SQRT1_2 - 1];
      const boundary = isRect ? rectOutlineMark(pc, phx, phy) : circleMark(pc, phx, 'thin');
      groups.push({ role: 'detail', id: d.id, view: d.view, marks: [boundary, { kind: 'text', at, text: d.id, size: p.text, anchor: 'start', bold: true }, { kind: 'text', at: [at[0], at[1] - 3.5], text: `SEE SHEET ${to}`, size: p.dimensionText === 'unidirectional' ? 3 : 2, anchor: 'start' }] });
      continue;
    }
    const projection = clipProjectionToDetail(parent.projection, d);
    const cut = parent.rings.length ? clipRingsToDetail(parent.rings, d) : { rings: [], kept: [] };
    if (!projection.edges.length && !cut.rings.length) missing.push({ id: d.id, why: 'empty' });
    const k = detailScale(d, layout.scale), khx = k * hx, khy = k * hy;
    if (!viewOnly) {
      const pc = toSheet(parent.placement, d.center);
      const phx = hx * parent.placement.scale, phy = hy * parent.placement.scale;
      const boundary = isRect ? rectOutlineMark(pc, phx, phy) : circleMark(pc, phx, 'thin');
      const labelAt: XY = isRect ? [pc[0] + phx + 1, pc[1] - phy - 1] : [pc[0] + phx * Math.SQRT1_2 + 1, pc[1] - phy * Math.SQRT1_2 - 1];
      groups.push({ role: 'detail', id: d.id, view: d.view, marks: [boundary, { kind: 'text', at: labelAt, text: d.id, size: p.text, anchor: 'start', bold: true }] });
    }
    let at: XY | null = d.at ?? null;
    if (!at) { const room = detailRoom(layout, taken, 2 * khx, 2 * khy + DETAIL_LABEL); if (room) at = [room[0] + khx, room[1] + khy]; }
    if (!at) { missing.push({ id: d.id, why: 'room' }); continue; }
    const placement: ViewPlacement = { id: 'detail', scale: k, origin: [at[0] - k * d.center[0], at[1] + k * d.center[1]], box: [at[0] - khx, at[1] - khy, at[0] + khx, at[1] + khy] };
    const marks: Mark[] = [];
    const showHidden = settings.hidden && !isSectionRef(d.view);
    for (const visible of [false, true]) for (const e of projection.edges) for (const piece of e.pieces) {
      if (piece.ink === false || piece.visible !== visible || (!visible && !showHidden)) continue;
      marks.push(curveMark(placement, piece.curve, !visible ? 'hidden' : e.tangent ? 'thin' : 'visible'));
    }
    const bodies = parent.ringBodies ? cut.kept.map(i => parent.ringBodies![i]) : undefined;
    for (const g of hatchGroups(cut.rings, bodies)) marks.push({ kind: 'hatch', rings: g.rings.map(r => r.map(q => toSheet(placement, q))), spacing: g.spacing, angle: g.angle, pen: 'thin' });
    marks.push(isRect ? rectOutlineMark(at, khx, khy) : circleMark(at, khx, 'thin'));
    const ref: DetailRef = `detail:${d.id}`;
    groups.push({ role: 'detail', id: d.id, view: ref, marks });
    for (const dim of settings.dimensions) if (dim.view === ref) {
      const r = resolveDimension({ [ref]: projection }, dim, d, showHidden, parent.projection), shown = r.ok ? withShownText(r, callout, p) : r;
      resolved.set(dim.id, shown);
      if (!shown.ok) continue;
      const dm = dimensionMarks(placement, shown, p); if (dim.basic) dm.push(...basicBox(dm));
      groups.push({ role: 'dimension', id: dim.id, view: ref, marks: dm });
    }
    let below = placement.box[3];
    for (const g of groups) if (g.role === 'dimension' && g.view === ref) for (const m of g.marks) for (const q of markPoints(m)) if (q[0] >= placement.box[0] - 2 && q[0] <= placement.box[2] + 2 && q[1] > below) below = q[1];
    const from = viewOnly ? ctx!.where[d.view] : undefined;
    groups.push({ role: 'label', marks: [{ kind: 'text', at: [at[0], below + DETAIL_LABEL], text: `DETAIL ${d.id} (${scaleLabel(k)})`, size: ordinaryTextHeight(p), anchor: 'middle' }, ...(from ? [{ kind: 'text' as const, at: [at[0], below + DETAIL_LABEL + 3.5] as XY, text: `FROM SHEET ${from}`, size: p.dimensionText === 'unidirectional' ? 3 : 2, anchor: 'middle' as const }] : [])] });
    const box: Rect = [placement.box[0], placement.box[1], placement.box[2], below + DETAIL_LABEL + (from ? 3.5 : 0)];
    taken.push(box);
    details.push({ detail: { id: d.id, view: d.view, scale: k, placement, projection }, box });
  }
  for (const dim of settings.dimensions) if (isDetailRef(dim.view) && !resolved.has(dim.id)) resolved.set(dim.id, { ok: false, dim, reason: `Its detail (${detailLetter(dim.view)}) is not on the sheet.` });
  return { groups, details, missing, resolved };
}

/**
 * Place first-class sheet-metal Flat Pattern views onto the sheet alongside orthographic/pictorial views (#3859):
 * renders exact outline/cutout/circle marks, ISO 128 bend centerlines (Type 04 UP / Type 05 DOWN),
 * upright bend notes, optional hole center marks, view titles, and attached `flat_pattern:<id>` dimensions.
 */
export function flatPatternGroups(
  layout: SheetLayout,
  settings: DrawingSettings,
  before: readonly MarkGroup[],
  placedSections: NonNullable<Sheet['sections']>,
  extraBoxes: readonly Rect[],
  flatInputs: readonly SheetFlatPatternInput[],
  p: StandardPreset,
  callout?: (edge: string, diameter?: number, f?: LengthFormat) => string | null,
): {
  groups: MarkGroup[];
  placed: { flatPattern: SheetFlatPatternPlaced; box: Rect }[];
  missing: SheetFlatPatternMissing[];
  resolved: Map<string, Resolved>;
} {
  const groups: MarkGroup[] = [];
  const placed: { flatPattern: SheetFlatPatternPlaced; box: Rect }[] = [];
  const missing: SheetFlatPatternMissing[] = [];
  const resolved = new Map<string, Resolved>();
  const taken = takenOf(layout, before, [...placedSections.map(x => x.placement.box), ...extraBoxes]);

  for (const item of flatInputs) {
    const { spec, resolved: src } = item;
    if (!src.ok) {
      missing.push({
        id: spec.id,
        why: src.code === 'BODY_NOT_FOUND' ? 'body-not-found' : 'not-a-sheet',
        code: src.code,
        message: src.message,
      });
      continue;
    }

    const { projected, bodyKey } = src;
    const pr = projected.projection;
    const ref: FlatPatternRef = projected.ref;
    const modelW = Math.max(1e-6, pr.max[0] - pr.min[0]);
    const modelH = Math.max(1e-6, pr.max[1] - pr.min[1]);

    let k = spec.scale ?? layout.scale;
    let at: XY | null = spec.at ? [spec.at[0], spec.at[1]] : null;

    if (!at) {
      const candidateScales = spec.scale !== undefined
        ? [spec.scale]
        : [layout.scale, ...SCALES.filter(s => s < layout.scale)];
      for (const s of candidateScales) {
        const w = s * modelW;
        const h = s * modelH;
        const room = detailRoom(layout, taken, w, h + DETAIL_LABEL);
        if (room) {
          k = s;
          at = [room[0] + w / 2, room[1] + h / 2];
          break;
        }
      }
    }

    if (!at) {
      missing.push({
        id: spec.id,
        why: 'room',
        code: 'NO_ROOM',
        message: `[NO_ROOM] Flat pattern view "${spec.id}" does not fit in the remaining sheet area.`,
      });
      continue;
    }

    const w = k * modelW;
    const h = k * modelH;
    const cx = 0.5 * (pr.min[0] + pr.max[0]);
    const cy = 0.5 * (pr.min[1] + pr.max[1]);
    const placement: ViewPlacement = {
      id: 'flat_pattern',
      scale: k,
      origin: [at[0] - k * cx, at[1] + k * cy],
      box: [at[0] - w / 2, at[1] - h / 2, at[0] + w / 2, at[1] + h / 2],
    };

    // 1. Exact outline, cutouts & circular hole marks (zero polyline approximation)
    const viewMarks: Mark[] = [];
    for (const e of pr.edges) {
      for (const piece of e.pieces) {
        if (piece.ink === false || !piece.visible) continue;
        viewMarks.push(curveMark(placement, piece.curve, e.tangent ? 'thin' : 'visible'));
      }
    }
    if (spec.showCenterMarks !== false && settings.centers !== false) {
      viewMarks.push(...centreMarks(placement, pr));
    }
    groups.push({ role: 'view', flatPattern: true, id: spec.id, view: ref, marks: viewMarks });

    // 2. ISO 128 Bend Centerlines (UP = Type 04 'center', DOWN = Type 05 'phantom') & Bend Notes
    if (spec.showBendLines !== false) {
      const upMarks: Mark[] = [];
      const downMarks: Mark[] = [];
      for (const bl of projected.bendLines) {
        const dest = bl.direction === 'up' ? upMarks : downMarks;
        for (const [sa, sb] of bl.segments) {
          dest.push({ kind: 'line', a: toSheet(placement, sa), b: toSheet(placement, sb), pen: bl.pen });
        }
        if (bl.arc) {
          const r = bl.arc.radius;
          const aStart = Math.atan2(bl.arc.start[1] - bl.arc.center[1], bl.arc.start[0] - bl.arc.center[0]);
          const aEnd = Math.atan2(bl.arc.end[1] - bl.arc.center[1], bl.arc.end[0] - bl.arc.center[0]);
          let sweep = (bl.arc.ccw ? aEnd - aStart : aStart - aEnd) % (2 * Math.PI);
          if (sweep <= 1e-9) sweep += 2 * Math.PI;
          const t0 = bl.arc.ccw ? aStart : aEnd;
          dest.push(
            curveMark(
              placement,
              { kind: 'arc', center: bl.arc.center, u: [r, 0], v: [0, r], t0, t1: t0 + sweep },
              bl.pen,
            ),
          );
        }
      }
      if (upMarks.length) {
        groups.push({ role: 'view', flatPattern: true, bendLine: 'up', id: `${spec.id}:bends-up`, view: ref, marks: upMarks });
      }
      if (downMarks.length) {
        groups.push({ role: 'view', flatPattern: true, bendLine: 'down', id: `${spec.id}:bends-down`, view: ref, marks: downMarks });
      }
    }

    if (spec.showBendNotes !== false && projected.bendLines.length > 0) {
      const noteSize = Math.max(2, ordinaryTextHeight(p) * 0.85);
      const offsetSheetMM = Math.max(2.2, noteSize * 0.9);
      for (const bl of projected.bendLines) {
        const anchorSheet = toSheet(placement, bl.noteAnchor);
        // noteNormal is y-up in view space -> flip Y into sheet space (y-down)
        const notePos: XY = [
          anchorSheet[0] + bl.noteNormal[0] * offsetSheetMM,
          anchorSheet[1] - bl.noteNormal[1] * offsetSheetMM,
        ];
        groups.push({
          role: 'note',
          flatPattern: true,
          bendNote: true,
          id: `${spec.id}:${bl.name}`,
          view: ref,
          marks: [{
            kind: 'text',
            at: notePos,
            text: bl.noteText,
            size: noteSize,
            anchor: 'middle',
            ...(Math.abs(bl.noteAngleDeg) > 1e-3 ? { angle: bl.noteAngleDeg } : {}),
          }],
        });
      }
    }

    // 3. Resolve dimensions bound to `flat_pattern:${spec.id}`
    for (const d of settings.dimensions) {
      if (d.view !== ref) continue;
      const r = resolveDimension({ [ref]: pr }, d);
      const shown = r.ok ? withShownText(r, callout, p, settings) : r;
      resolved.set(d.id, shown);
      if (!shown.ok) continue;
      const dm = dimensionMarks(placement, shown, p);
      if (d.basic) dm.push(...basicBox(dm));
      groups.push({ role: 'dimension', id: d.id, view: ref, marks: dm });
    }

    // 4. View title label under the flat pattern
    const [x0, , x1, y1] = placement.box;
    let below = y1;
    for (const g of groups) {
      if (g.role === 'dimension' && g.view === ref) {
        for (const m of g.marks) {
          for (const q of markPoints(m)) {
            if (q[0] >= x0 - 2 && q[0] <= x1 + 2 && q[1] > below) below = q[1];
          }
        }
      }
    }
    const baseTitle = spec.label ?? 'FLAT PATTERN';
    const tags: string[] = [];
    if (Math.abs(k - layout.scale) > 1e-12) tags.push(scaleLabel(k));
    if (projected.rotationDeg !== 0) tags.push(`ROT ${projected.rotationDeg}°`);
    const labelText = tags.length ? `${baseTitle} (${tags.join(', ')})` : baseTitle;
    groups.push({
      role: 'label',
      flatPattern: true,
      id: `${spec.id}:label`,
      view: ref,
      marks: [{
        kind: 'text',
        at: [(x0 + x1) / 2, below + DETAIL_LABEL],
        text: labelText,
        size: ordinaryTextHeight(p),
        anchor: 'middle',
      }],
    });

    const box: Rect = [placement.box[0], placement.box[1], placement.box[2], below + DETAIL_LABEL];
    taken.push(box);
    placed.push({
      flatPattern: {
        id: spec.id,
        bodyKey,
        scale: k,
        rotationDeg: projected.rotationDeg,
        widthMM: projected.widthMM,
        heightMM: projected.heightMM,
        placement,
        projection: pr,
        bendLines: projected.bendLines,
      },
      box,
    });
  }

  return { groups, placed, missing, resolved };
}

function detailParent(layout: SheetLayout, views: DrawingViews, placedSections: NonNullable<Sheet['sections']>, sections: readonly SheetSection[], d: DrawingDetail): { placement: ViewPlacement; projection: BrepProjection; rings: XY[][]; ringBodies?: number[] } | null {
  if (isSectionRef(d.view)) {
    const id = sectionLetter(d.view), p = placedSections.find(x => x.id === id), sec = sections.find(x => x.id === id);
    return p && sec ? { placement: p.placement, projection: p.projection, rings: sec.rings, ...(sec.ringBodies ? { ringBodies: sec.ringBodies } : {}) } : null;
  }
  const v = layout.views[d.view];
  return v.hidden ? null : { placement: v, projection: views[d.view], rings: [] };
}

function foreignParent(views: DrawingViews, sections: readonly SheetSection[], d: DrawingDetail): { placement: ViewPlacement; projection: BrepProjection; rings: XY[][]; ringBodies?: number[] } | null {
  const none = { id: 'detail', scale: 1, origin: [0, 0], box: [0, 0, 0, 0] } as ViewPlacement;
  if (isSectionRef(d.view)) { const id = sectionLetter(d.view), sec = sections.find(x => x.id === id); return sec ? { placement: none, projection: sec.projection, rings: sec.rings, ...(sec.ringBodies ? { ringBodies: sec.ringBodies } : {}) } : null; }
  return { placement: none, projection: views[d.view], rings: [] };
}

function detailRoom(layout: SheetLayout, taken: readonly Rect[], w: number, h: number): XY | null {
  const [fx0, fy0, fx1, fy1] = layout.frame, g = DETAIL_GAP;
  for (let x1 = fx1 - g; x1 - w >= fx0 + g; x1 -= 5) for (let y0 = fy0 + g; y0 + h <= fy1 - g; y0 += 5) {
    const box: Rect = [x1 - w, y0, x1, y0 + h];
    if (!taken.some(r => meets(box, r, g)) && !meets(box, layout.title, g)) return [box[0], box[1]];
  }
  return null;
}

const meets = (a: Rect, b: Rect, gap = 1) => a[0] < b[2] + gap && b[0] < a[2] + gap && a[1] < b[3] + gap && b[1] < a[3] + gap;

export function takenOf(layout: SheetLayout, groups: readonly MarkGroup[], extra: readonly Rect[] = []): Rect[] {
  const out: Rect[] = [layout.title, ...extra];
  for (const id of ALL_VIEW_IDS) { const v = layout.views[id]; if (v && !v.hidden) out.push(v.box); }
  for (const x of layout.sections ?? []) out.push(x.box);
  for (const g of groups) if (g.role === 'balloon') for (const m of g.marks) if (m.kind === 'arc') out.push([m.center[0] - m.u[0], m.center[1] - m.v[1], m.center[0] + m.u[0], m.center[1] + m.v[1]]);
  for (const g of groups) if (g.role !== 'frame' && g.role !== 'title' && g.role !== 'view') for (const m of g.marks) if (m.kind === 'text') { const q = textCorners(m.at, m.text, m.size, m.anchor, m.angle ?? 0, !!m.bold); out.push([Math.min(...q.map(p => p[0])), Math.min(...q.map(p => p[1])), Math.max(...q.map(p => p[0])), Math.max(...q.map(p => p[1]))]); }
  return out;
}

export function tableGroups(layout: SheetLayout, settings: DrawingSettings, before: readonly MarkGroup[], contentOf?: (t: DrawingTable) => TableContent | { error: string }, extra: readonly Rect[] = []): { groups: MarkGroup[]; placed: NonNullable<Sheet['tables']> } {
  const groups: MarkGroup[] = [], placed: NonNullable<Sheet['tables']> = [], taken = takenOf(layout, before, extra), textHeight = ordinaryTextHeight(presetFor(settings));
  for (const t of settings.tables ?? []) if (t.at) { const c = tableContentOf(t, contentOf, settings); taken.push(tableLayout(c.content, t.at, t.corner ?? 'top-left', textHeight).box); }
  for (const t of settings.tables ?? []) {
    const { content, error } = tableContentOf(t, contentOf, settings);
    let l = t.at ? tableLayout(content, t.at, t.corner ?? 'top-left', textHeight) : tableLayout(content, [layout.title[2], layout.title[1] - 3], 'bottom-right', textHeight);
    if (!t.at) {
      const at = roomIn(layout, taken, l.box[2] - l.box[0], l.box[3] - l.box[1]);
      const blocks = at || t.whole ? null : inBlocks(layout, taken, content, textHeight);
      if (blocks) {
        for (const [k, b] of blocks.entries()) { taken.push(b.box); groups.push({ role: 'table', id: t.id, marks: b.marks }); placed.push({ id: t.id, box: b.box, part: [k + 1, blocks.length], ...(error ? { error } : {}) }); }
        continue;
      }
      if (at) l = tableLayout(content, at, 'top-left', textHeight); taken.push(l.box);
    }
    groups.push({ role: 'table', id: t.id, marks: l.marks });
    placed.push({ id: t.id, box: l.box, ...(error ? { error } : {}) });
  }
  return { groups, placed };
}

export const TABLE_BLOCKS_MAX = 6;

function inBlocks(layout: SheetLayout, taken: readonly Rect[], content: TableContent, textHeight: number): TableLayout[] | null {
  const n = content.rows.length, rest = content.columns.length - 1, tries: [number, number][] = [];
  for (let m = 1; m <= Math.min(3, Math.max(1, rest)); m++) for (let k = 1; k <= Math.min(n, TABLE_BLOCKS_MAX); k++) if (m * k > 1 && m * k <= TABLE_BLOCKS_MAX) tries.push([m, k]);
  tries.sort((a, b) => a[0] * a[1] - b[0] * b[1] || a[0] - b[0]);
  for (const [m, k] of tries) {
    const groups = columnGroups(content, m, textHeight), room = [...taken], out: TableLayout[] = [], total = m * k;
    for (const cols of groups) for (let i = 0, start = 0; i < k; i++) {
      const size = Math.floor(n / k) + (i < n % k ? 1 : 0), first = out.length === 0, last = out.length === total - 1;
      const part: TableContent = { columns: cols.map(c => content.columns[c]), rows: content.rows.slice(start, start + size).map(r => cols.map(c => r[c])), ...(first && content.title ? { title: content.title } : {}), ...(last && content.notes ? { notes: content.notes } : {}) };
      start += size;
      const probe = tableLayout(part, [0, 0], 'top-left', textHeight), at = roomIn(layout, room, probe.box[2] - probe.box[0], probe.box[3] - probe.box[1]);
      if (!at) break;
      const placedBlock = tableLayout(part, at, 'top-left', textHeight); room.push(placedBlock.box); out.push(placedBlock);
    }
    if (out.length === total) return out;
  }
  return null;
}

function columnGroups(content: TableContent, m: number, textHeight: number): number[][] {
  if (m === 1) return [content.columns.map((_, i) => i)];
  const widths = tableSize(content, textHeight).widths, rest = widths.slice(1), sum = rest.reduce((a, b) => a + b, 0), out: number[][] = [];
  let at = 1;
  for (let g = 0; g < m; g++) {
    const cols = [0], target = sum * (g + 1) / m;
    let acc = rest.slice(0, at - 1).reduce((a, b) => a + b, 0);
    while (at < widths.length && (g === m - 1 || acc + widths[at] / 2 <= target || cols.length === 1)) { cols.push(at); acc += widths[at]; at++; }
    out.push(cols);
  }
  return out.filter(c => c.length > 1);
}

export function roomIn(layout: SheetLayout, taken: readonly Rect[], w: number, h: number): XY | null {
  const [fx0, fy0, fx1, fy1] = layout.frame, right = layout.title[2], bottom = layout.title[1] - 3;
  // Pass 1 (preferred): right-aligned above the title block (also testing exact top-border clearance
  // so 5 mm step quantization never wastes vertical room for tall tables).
  for (let dx = 0; right - dx - w >= fx0; dx += 5) {
    for (let dy = 0; bottom - dy - h >= fy0; dy += 5) {
      const box: Rect = [right - dx - w, bottom - dy - h, right - dx, bottom - dy];
      if (box[2] <= fx1 && !taken.some(r => meets(box, r))) return [box[0], box[1]];
    }
    const topY = fy0 + 2;
    if (topY + h <= bottom) {
      const topBox: Rect = [right - dx - w, topY, right - dx, topY + h];
      if (topBox[2] <= fx1 && !taken.some(r => meets(topBox, r))) return [topBox[0], topBox[1]];
    }
  }
  // Pass 2: use open sheet space beside the title block (e.g. lower-left strip) before splitting into blocks.
  for (let x = fx0 + 2; x + w <= fx1 - 2; x += 5) for (let y = fy1 - h - 2; y >= fy0 + 2; y -= 5) {
    const box: Rect = [x, y, x + w, y + h];
    if (!taken.some(r => meets(box, r))) return [box[0], box[1]];
  }
  return null;
}

export function tableRoom(layout: SheetLayout, sheet: Sheet, id: string): XY | null {
  const self = sheet.tables?.find(x => x.id === id); if (!self) return null;
  const taken = [...takenOf(layout, sheet.groups.filter(g => !(g.role === 'table' && g.id === id)), (sheet.details ?? []).map(x => x.placement.box)), ...(sheet.tables ?? []).filter(x => x.id !== id).map(x => x.box)];
  return roomIn(layout, taken, self.box[2] - self.box[0], self.box[3] - self.box[1]);
}

export function tableContentOf(t: DrawingTable, contentOf?: (t: DrawingTable) => TableContent | { error: string }, settings?: DrawingSettings): { content: TableContent; error?: string } {
  if (t.from === 'revisions') {
    const allMarkers = settings?.sheetContext?.allRevisionMarkers ?? settings?.revisionMarkers ?? [];
    const summaries = settings ? revisionLocationSummaryMap(settings) : undefined;
    return { content: revisionTableContent(settings?.revisions ?? [], t.title, summaries, allMarkers.length > 0) };
  }
  const c = t.from ? contentOf?.(t) ?? { error: 'its source was not run for this sheet' } : { ...(t.title ? { title: t.title } : {}), columns: t.columns ?? [], rows: t.rows ?? [] };
  return 'error' in c ? { content: { title: t.title ?? (t.from ?? t.id).toUpperCase(), columns: [{ key: 'why', label: 'NOT AVAILABLE' }], rows: [[c.error]] }, error: c.error } : { content: t.from ? tableInUnits(c, presetFor(settings ?? {})) : c };
}

const LENGTH_CELL = /^(\d+(?:\.\d+)?)(\*?)$/;

function tableInUnits(c: TableContent, p: StandardPreset): TableContent {
  if (p.units === 'mm') return c;
  const lengths = c.columns.map((col, i) => col.unit === 'mm' && c.rows.every(r => r[i] === null || typeof r[i] === 'number' || (typeof r[i] === 'string' && LENGTH_CELL.test(r[i] as string))));
  const sections = c.columns.some(col => col.key === 'section');
  if (!lengths.some(Boolean) && !sections) return c;
  const cell = (v: TableCell): TableCell => {
    if (typeof v === 'number') return formatLength(v, p);
    const m = typeof v === 'string' ? LENGTH_CELL.exec(v) : null;
    return m ? `${formatLength(Number(m[1]), p)}${m[2]}` : v;
  };
  return { ...c, columns: c.columns.map((col, i) => lengths[i] ? { key: col.key, label: col.label, unit: 'inch', align: 'end' as const } : col), rows: c.rows.map(r => r.map((v, i) => lengths[i] ? cell(v) : v)), ...(sections ? { notes: [...(c.notes ?? []), 'Section sizes are in mm'] } : {}) };
}
