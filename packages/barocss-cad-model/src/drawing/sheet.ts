// The sheet as a display list in sheet millimetres (y down): orchestrates views, sections, details,
// annotations, tables, label collision avoidance, and crossing breaks, while re-exporting sheet primitives.
import type { FaceThread } from '../util/threads';
import type { Bom } from '../bom/core';
import type { StudioDoc } from '../doc/types';
import type { WeldJoint } from '../frames/welds';
import { resolveArcCenterline, type ResolvedArcCenterline } from './arcCenterline';
import { balloonMarks, type BodyFaces } from './balloons';
import { BISECTOR_EXTENSION_MM, resolveBisectorCenterline, type ResolvedBisectorCenterline } from './bisectorCenterline';
import { clipProjectionOutside } from './breaks';
import type { DrawingCallout } from './callout';
import { resolveCenterMarkGroup, type ResolvedCenterMarkGroup } from './centerMarkGroup';
import { centerOfMassSymbolMarks, resolveCenterOfMass, type DrawingBodyMassSource, type ResolvedCenterOfMass } from './centerOfMass';
import { centreMarks } from './centres';
import { ambiguousFrameDimensions } from './controls';
import { applyLinearCrossingBreaks } from './crossingBreak';
import { sheetDatumTargetConflicts } from './datumTargets';
import { resolveDimension, type Resolved } from './dimensions';
import { edgeConditionMarks, resolveEdgeCondition, type ResolvedEdgeCondition } from './edgeCondition';
import { baselineGroupMarks, resolveBaselineGroup, type ResolvedBaselineGroup } from './baseline';
import type { DrawingTableContext } from './fitList';
import { hatchTextExclusion } from './hatchClearance';
import { holeTableSheetLayout, holeTableViewMarks, resolveHoleTable, type ResolvedHoleTable } from './holeTable';
import { inspectionItemMarks, inspectionTableContent, resolveAllInspectionItems, resolveInspectionItems } from './inspectionItems';
import { placeShortLinearText } from './labelPlacement';
import { ordinateGroupMarks, resolveOrdinateGroup, type ResolvedOrdinateGroup } from './ordinate';
import { resolveRevisionMarkers, revisionMarkerMarks } from './revisionMarkers';
import { drawingScopeOf } from './scope';
import { breakLines, cuttingPlane, datumMarks, datumTargetMarks, frameMarks, frameMarksAt, noteMarks, sectionMarks, titleBlock } from './sheetAnnotations';
import { dimensionMarks, withShownText } from './sheetDimensions';
import { apartSections, detailGroups, flatPatternGroups, roomIn, tableContentOf, tableGroups, takenOf, type Rect } from './sheetPacking';
import {
  basicBox, curveMark, markPoints, ordinaryTextHeight, PENS, placementOf, projectionOf, rect,
  type Mark, type MarkGroup, type Sheet, type SheetFlatPatternInput, type SheetSection, type SheetSectionPlaced,
} from './sheetTypes';
import { hasUnitSettings, lengthFormats, presetFor } from './standard';
import { tableLayout, type TableContent } from './table';
import { textWidth } from './text';
import { threadMarks } from './threads';
import {
  ALL_VIEW_IDS, flatPatternId, isFlatPatternRef, isPictorialView, isSectionRef, isViewId, sameSection, sectionLetter, sectionsOf, VIEW_IDS,
  type DrawingSection, type DrawingSettings, type DrawingTable, type DrawingViews,
  type SectionRef, type SheetViewId, type ViewId, type XY,
} from './types';
import { allViewsFor, toSheet, VIEWS, type SectionPlacement, type SheetLayout } from './views';
import { explodeTrailLineStyle, isExplodeTrailEdge, isPhantomOverlayEdge } from '@barocss/cad-projection';
import { resolveVirtualSharp, VIRTUAL_SHARP_OVERSHOOT_MM, type ResolvedVirtualSharp } from './virtualSharp';
import { weldSymbols } from './welds';

export {
  basicBox, curveMark, HATCH_ANGLES, HATCH_SPACING, hatchGroups, PENS, placementOf, projectionOf,
  sectionExtents, sectionMiddle, sheetSections, TEXT,
  type CrossingBreakSplitInfo, type Head, type LineRole, type Mark, type MarkGroup, type Pen,
  type Sheet, type SheetDetail, type SheetFlatPatternInput, type SheetFlatPatternMissing, type SheetFlatPatternPlaced,
  type SheetSection, type SheetSectionPlaced,
} from './sheetTypes';
export {
  dimensionLine, dimensionMarks, dimensionText, linearArrowPolicy, toleranceText, valueMarks, withShownText,
} from './sheetDimensions';
export { datumMarks, datumTargetMarks, frameMarks, hatch, NOTE_LINE, noteMarks, TITLE_ROOM } from './sheetAnnotations';
export { REVOLVED_ON, revolvedPlacement, TABLE_BLOCKS_MAX, tableRoom } from './sheetPacking';

export function buildSheet(
  views: DrawingViews,
  layout: SheetLayout,
  settings: DrawingSettings,
  meta: {
    title: string;
    date: string;
    svgSectionTextClearance?: boolean;
    source?: string;
    callout?: DrawingCallout;
    threads?: ReadonlyMap<string, FaceThread>;
    tableContent?: (t: DrawingTable, context?: DrawingTableContext) => TableContent | { error: string };
    welds?: readonly WeldJoint[];
    bom?: Bom;
    bodyFaces?: BodyFaces;
    bodyMassSources?: ReadonlyMap<string, DrawingBodyMassSource>;
    doc?: StudioDoc;
    flatPatterns?: readonly SheetFlatPatternInput[];
  },
  sections?: readonly SheetSection[],
): Sheet {
  const p = presetFor(settings);
  const groups: MarkGroup[] = [];
  const ambiguous = ambiguousFrameDimensions(settings);
  const attachedFrames = (settings.frames ?? []).filter(frame => frame.dim !== undefined && !ambiguous.has(frame.dim));
  const [W, H] = layout.size, f = layout.frame;
  groups.push({ role: 'frame', marks: [rect([0, 0, W, H], 'thin'), rect(f, 'frame')].flat() });
  groups.push({ role: 'title', marks: titleBlock(layout, settings, meta, p) });
  for (const id of ALL_VIEW_IDS) {
    const v = layout.views[id], pr = views[id], marks: Mark[] = [];
    if (!v || !pr || v.hidden) continue;
    const projected = v.breaks ? clipProjectionOutside(pr, v.breaks) : pr;
    const pictorial = isPictorialView(id);
    const showHidden = settings.hidden && !pictorial;
    const isOverlayOrTrail = (e: { readonly name: string }) => isPhantomOverlayEdge(e) || isExplodeTrailEdge(e);
    for (const visible of showHidden ? [false, true] : [true]) for (const e of projected.edges) {
      if (isOverlayOrTrail(e)) continue;
      for (const piece of e.pieces) {
        if (piece.ink === false || piece.visible !== visible) continue;
        marks.push(curveMark(v, piece.curve, !visible ? 'hidden' : e.tangent ? 'thin' : 'visible'));
      }
    }
    for (const e of projected.edges) {
      if (!isOverlayOrTrail(e)) continue;
      const pen = isExplodeTrailEdge(e) && explodeTrailLineStyle(e) === 'center' ? 'center' : 'phantom';
      for (const piece of e.pieces) {
        if (piece.ink === false || !piece.visible) continue;
        marks.push(curveMark(v, piece.curve, pen));
      }
    }
    const baseProjected = projected.edges.some(isOverlayOrTrail)
      ? { ...projected, edges: projected.edges.filter(e => !isOverlayOrTrail(e)) }
      : projected;
    if (!pictorial && settings.centers !== false) marks.push(...centreMarks(v, baseProjected));
    if (!pictorial && meta.threads) marks.push(...threadMarks(v, baseProjected, meta.threads, showHidden));
    if (v.breaks) marks.push(...breakLines(v));
    groups.push({ role: 'view', view: id, marks });
  }
  const arcCenterlines: ResolvedArcCenterline[] = (settings.arcCenterlines ?? []).map((item): ResolvedArcCenterline => {
    const v = layout.views[item.view];
    if (v.hidden) return { ok: false, item, reason: `Its view (${item.view}) is not shown.` };
    if (v.breaks?.length) return { ok: false, item, reason: 'Curved centerlines are not supported on a broken view.' };
    const resolved = resolveArcCenterline(views[item.view], item.first, item.second, item.view);
    return resolved.ok ? { ok: true, item, geometry: resolved.geometry } : { ok: false, item, reason: resolved.reason };
  });
  if (settings.centers !== false) {
    for (const r of arcCenterlines) {
      if (!r.ok) continue;
      const v = layout.views[r.item.view], g = r.geometry, C = toSheet(v, g.center), R = g.midRadius * v.scale;
      groups.push({ role: 'view', arcCenterline: true, id: r.item.id, view: r.item.view, marks: [{ kind: 'arc', center: C, u: [R, 0], v: [0, -R], t0: g.startAngle, t1: g.startAngle + g.sweep, pen: 'center' }] });
    }
  }
  const centerMarkGroups: ResolvedCenterMarkGroup[] = (settings.centerMarkGroups ?? []).map((item): ResolvedCenterMarkGroup => {
    const v = layout.views[item.view];
    if (v.hidden) return { ok: false, item, reason: `Its view (${item.view}) is not shown.` };
    if (v.breaks?.length) return { ok: false, item, reason: 'Hole row center mark groups are not supported on a broken view.' };
    const resolved = resolveCenterMarkGroup(views[item.view], item.members, item.view);
    return resolved.ok ? { ok: true, item, geometry: resolved.geometry } : { ok: false, item, reason: resolved.reason };
  });
  if (settings.centers !== false) {
    for (const r of centerMarkGroups) {
      if (!r.ok || !r.item.connectingLines) continue;
      const v = layout.views[r.item.view];
      groups.push({ role: 'view', centerMarkGroup: true, id: r.item.id, view: r.item.view, marks: r.geometry.segments.map(([a, b]): Mark => ({ kind: 'line', a: toSheet(v, a), b: toSheet(v, b), pen: 'center' })) });
    }
  }
  const bisectorCenterlines: ResolvedBisectorCenterline[] = (settings.bisectorCenterlines ?? []).map((item): ResolvedBisectorCenterline => {
    const v = layout.views[item.view];
    if (v.hidden) return { ok: false, item, reason: `Its view (${item.view}) is not shown.` };
    if (v.breaks?.length) return { ok: false, item, reason: 'Parallel-edge centerlines are not supported on a broken view.' };
    const resolved = resolveBisectorCenterline(views[item.view], item.first, item.second, item.view);
    return resolved.ok ? { ok: true, item, geometry: resolved.geometry } : { ok: false, item, reason: resolved.reason };
  });
  if (settings.centers !== false) {
    for (const r of bisectorCenterlines) {
      if (!r.ok) continue;
      const v = layout.views[r.item.view], A = toSheet(v, r.geometry.start), B = toSheet(v, r.geometry.end);
      const dx = B[0] - A[0], dy = B[1] - A[1], len = Math.hypot(dx, dy);
      if (len <= 1e-9) continue;
      const ux = dx / len, uy = dy / len;
      groups.push({ role: 'view', bisectorCenterline: true, id: r.item.id, view: r.item.view, marks: [{ kind: 'line', a: [A[0] - ux * BISECTOR_EXTENSION_MM, A[1] - uy * BISECTOR_EXTENSION_MM], b: [B[0] + ux * BISECTOR_EXTENSION_MM, B[1] + uy * BISECTOR_EXTENSION_MM], pen: 'center' }] });
    }
  }
  const virtualSharps: ResolvedVirtualSharp[] = (settings.virtualSharps ?? []).map((item): ResolvedVirtualSharp => {
    const v = layout.views[item.view];
    if (v.hidden) return { ok: false, item, reason: `Its view (${item.view}) is not shown.` };
    if (v.breaks?.length) return { ok: false, item, reason: 'Virtual sharps are not supported on a broken view.' };
    const resolved = resolveVirtualSharp(views[item.view], item.first, item.second, item.view);
    return resolved.ok ? { ok: true, item, geometry: resolved.geometry } : { ok: false, item, reason: resolved.reason };
  });
  for (const r of virtualSharps) {
    if (!r.ok) continue;
    const v = layout.views[r.item.view], V = toSheet(v, r.geometry.point), marks: Mark[] = [];
    for (const nearEnd of [r.geometry.firstNearEnd, r.geometry.secondNearEnd]) {
      const E = toSheet(v, nearEnd), dx = V[0] - E[0], dy = V[1] - E[1], len = Math.hypot(dx, dy);
      if (len <= 1e-9) continue;
      marks.push({ kind: 'line', a: E, b: [V[0] + (dx / len) * VIRTUAL_SHARP_OVERSHOOT_MM, V[1] + (dy / len) * VIRTUAL_SHARP_OVERSHOOT_MM], pen: 'thin' });
    }
    if (marks.length) groups.push({ role: 'view', virtualSharp: true, id: r.item.id, view: r.item.view, marks });
  }
  const centerOfMass: ResolvedCenterOfMass[] = (settings.centerOfMass ?? []).map((item): ResolvedCenterOfMass => {
    if (settings.scope?.kind === 'assembly') return { ok: false, item, reason: 'Center of mass is not supported in assembly drawings.' };
    const v = layout.views[item.view];
    if (v.hidden) return { ok: false, item, reason: `Its view (${item.view}) is not shown.` };
    if (v.breaks?.length) return { ok: false, item, reason: 'Center of mass is not supported on a broken view.' };
    const resolved = resolveCenterOfMass(views[item.view], item.bodyKey, item.view, meta.bodyMassSources, item.diameter);
    return resolved.ok ? { ok: true, item, geometry: resolved.geometry } : { ok: false, item, reason: resolved.reason };
  });
  for (const r of centerOfMass) {
    if (!r.ok || r.item.hidden) continue;
    const v = layout.views[r.item.view];
    groups.push({ role: 'view', centerOfMass: true, id: r.item.id, view: r.item.view, marks: centerOfMassSymbolMarks(toSheet(v, r.geometry.point), r.geometry.diameter) });
  }
  const ordinateGroups: ResolvedOrdinateGroup[] = (settings.ordinateGroups ?? []).map((group): ResolvedOrdinateGroup => {
    if (settings.scope?.kind === 'assembly') return { ok: false, group, reason: 'Ordinate dimension groups are not supported in assembly drawings.' };
    const v = layout.views[group.view];
    if (v.hidden) return { ok: false, group, reason: `Its view (${group.view}) is not shown.` };
    if (v.breaks?.length) return { ok: false, group, reason: 'Ordinate dimension groups are not supported on a broken view.' };
    return resolveOrdinateGroup(views[group.view], group, group.view, p, meta.bodyMassSources);
  });
  for (const r of ordinateGroups) {
    if (!r.ok) continue;
    groups.push({ role: 'dimension', ordinateGroup: true, id: r.group.id, view: r.group.view, marks: ordinateGroupMarks(layout.views[r.group.view], r, p) });
  }
  const baselineGroups: ResolvedBaselineGroup[] = (settings.baselineGroups ?? []).map((group): ResolvedBaselineGroup => {
    if (settings.scope?.kind === 'assembly') return { ok: false, group, reason: 'Baseline dimension sets are not supported in assembly drawings.' };
    const v = layout.views[group.view];
    if (!v || v.hidden) return { ok: false, group, reason: `Its view (${group.view}) is not shown.` };
    if (v.breaks?.length) return { ok: false, group, reason: 'Baseline dimension sets are not supported on a broken view.' };
    return resolveBaselineGroup(views[group.view], group, group.view, p, meta.bodyMassSources);
  });
  for (const r of baselineGroups) {
    if (!r.ok) continue;
    groups.push({ role: 'dimension', baselineGroup: true, id: r.group.id, view: r.group.view, marks: baselineGroupMarks(layout.views[r.group.view], r, p) });
  }
  const inViews = settings.dimensions.filter(d => isViewId(d.view)).map((d): Resolved => {
    const view = d.view as ViewId;
    const vp = layout.views[view], pr = views[view];
    if (!vp || !pr || vp.hidden) return { ok: false, dim: d, reason: `Its view (${view}) is not shown.` };
    if (d.kind === 'arc-length' && layout.views[view].breaks?.length) return { ok: false, dim: d, reason: 'Arc length dimensions are not supported on a broken view.' };
    if (d.kind === 'chamfer' && layout.views[view].breaks?.length) return { ok: false, dim: d, reason: '45° chamfer dimensions are not supported on a broken view.' };
    if (d.kind === 'radial-thickness' && layout.views[view].breaks?.length) return { ok: false, dim: d, reason: 'Radial thickness dimensions are not supported on a broken view.' };
    if (d.kind === 'cylinder-diameter' && layout.views[view].breaks?.length) return { ok: false, dim: d, reason: 'Cylinder side diameter dimensions are not supported on a broken view.' };
    if (d.kind === 'circle-separation' && layout.views[view].breaks?.length) return { ok: false, dim: d, reason: 'Circle separation dimensions are not supported on a broken view.' };
    if (d.kind === 'linear' && (d.a.at === 'virtual-sharp' || d.b.at === 'virtual-sharp') && layout.views[view].breaks?.length) return { ok: false, dim: d, reason: 'Virtual sharp dimensions are not supported on a broken view.' };
    if (d.kind === 'linear' && (d.a.at === 'com' || d.b.at === 'com')) {
      if (settings.scope?.kind === 'assembly') return { ok: false, dim: d, reason: 'Center-of-mass dimensions are not supported in assembly drawings.' };
      if (layout.views[view].breaks?.length) return { ok: false, dim: d, reason: 'Center-of-mass dimensions are not supported on a broken view.' };
    }
    const patternProblem = (message: string): Resolved => {
      const action = d.tol || d.basic || attachedFrames.some(frame => frame.dim === d.id)
        ? 'Review this dimension and its attached controls before replacing it.'
        : 'Run Auto-dimension to refresh it.';
      return { ok: false, dim: d, reason: `${message} ${action}` };
    };
    if (d.auto && meta.callout?.stalePatternSpacing?.(d)) return patternProblem('The hole pattern spacing uses an earlier copy count.');
    const resolved = resolveDimension(views, d, undefined, false, undefined, meta.bodyMassSources);
    if (!resolved.ok) return resolved;
    if (resolved.kind === 'diameter' && resolved.dim.auto) {
      const current = meta.callout?.patternQuantity?.(view, resolved.dim.edge, resolved.radius);
      if (current !== undefined && current !== (d.count ?? 1)) return patternProblem('The hole pattern quantity changed or cannot be verified.');
    }
    return withShownText(resolved, meta.callout, p, settings);
  });
  for (const r of inViews) if (r.ok) {
    const marks = dimensionMarks(layout.views[r.dim.view as ViewId], r, p, settings.scope?.kind !== 'assembly');
    if (r.dim.basic) marks.push(...basicBox(marks));
    groups.push({ role: 'dimension', id: r.dim.id, view: r.dim.view, marks });
  }
  for (const d of settings.datums ?? []) { if (layout.views[d.view].hidden) continue; const marks = datumMarks(layout, views, d, p); if (marks) groups.push({ role: 'datum', id: d.id, view: d.view, marks }); }
  const targetConflicts = sheetDatumTargetConflicts(settings.datumTargets, settings.sheetContext?.allDatumTargets);
  for (const d of settings.datumTargets ?? []) {
    if (targetConflicts.has(d) || layout.views[d.view].hidden) continue;
    const marks = datumTargetMarks(layout, views, d, p);
    if (marks) groups.push({ role: 'datum', datumTarget: true, id: d.id, view: d.view, marks });
  }
  for (const f of attachedFrames) {
    const g = groups.find(x => x.role === 'dimension' && x.id === f.dim), main = g?.marks.find((m): m is Extract<Mark, { kind: 'text' }> => m.kind === 'text');
    if (g && main) groups.push({ role: 'control', id: f.id, view: g.view, marks: frameMarks(main, f, p) });
  }
  for (const n of settings.notes ?? []) groups.push({ role: 'note', id: n.id, marks: noteMarks(layout, n, p, views, settings) });
  const cutting = new Map<string, MarkGroup>();
  for (const ps of layout.sections ?? []) { const sec = sections?.find(x => x.id === ps.section); const g = sec && cuttingPlane(layout, views, sec, settings.orientation, p, groups); if (g) cutting.set(ps.section, g); }
  for (const sec of sections ?? []) if (sec.removed && sectionsOf(settings).some(x => sameSection(x, sec)) && !settings.sheetContext?.sectionViewOnly.includes(sec.id)) {
    const g = cuttingPlane(layout, views, sec, settings.orientation, p, groups);
    const to = settings.sheetContext?.lineOnly.includes(sec.id) ? settings.sheetContext.where[`section:${sec.id}`] : undefined, first = g?.marks.find((m): m is Extract<Mark, { kind: 'text' }> => m.kind === 'text');
    if (g && to && first) g.marks.push({ kind: 'text', at: [first.at[0], first.at[1] + 3.5], text: `SEE SHEET ${to}`, size: p.dimensionText === 'unidirectional' ? 3 : 2, anchor: first.anchor });
    if (g) cutting.set(sec.id, g);
  }
  const labelDefs = allViewsFor();
  const viewBelows: Partial<Record<SheetViewId, number>> = {};
  const viewSpans: Partial<Record<SheetViewId, [number, number]>> = {};
  for (const id of ALL_VIEW_IDS) {
    const v = layout.views[id];
    if (!v || v.hidden) continue;
    viewBelows[id] = v.box[3];
    viewSpans[id] = [v.box[0] - 2, v.box[2] + 2];
  }
  const scanLabelGroups = (list: Iterable<MarkGroup>) => {
    for (const g of list) {
      if ((g.role !== 'dimension' && g.role !== 'datum' && g.role !== 'control' && g.role !== 'section') || !g.view) continue;
      const span = viewSpans[g.view as SheetViewId];
      if (!span) continue;
      let below = viewBelows[g.view as SheetViewId]!;
      const [lo, hi] = span;
      for (const m of g.marks) for (const pt of markPoints(m)) if (pt[0] >= lo && pt[0] <= hi && pt[1] > below) below = pt[1];
      viewBelows[g.view as SheetViewId] = below;
    }
  };
  scanLabelGroups(groups);
  scanLabelGroups(cutting.values());
  for (const id of ALL_VIEW_IDS) {
    const v = layout.views[id];
    if (!v || v.hidden) continue;
    groups.push({ role: 'label', view: id, marks: [{ kind: 'text', at: [(v.box[0] + v.box[2]) / 2, viewBelows[id]! + 7], text: labelDefs[id].label, size: ordinaryTextHeight(p), anchor: 'middle' }] });
  }
  const onSheet: SheetSectionPlaced[] = [], inSections = new Map<string, Resolved>();
  for (const lp of layout.sections ?? []) {
    const sec = sections?.find(x => x.id === lp.section); if (!sec) continue;
    const parent = lp.of !== 'top' ? groups.find(g => g.role === 'label' && g.view === lp.of)?.marks[0] as Extract<Mark, { kind: 'text' }> | undefined : undefined;
    const shift = parent ? Math.max(0, parent.at[1] + 6 - lp.box[1]) : 0;
    const placed: SectionPlacement = { ...lp, origin: [lp.origin[0], lp.origin[1] + shift], box: [lp.box[0], lp.box[1] + shift, lp.box[2], lp.box[3] + shift] };
    groups.push({ role: 'section', id: sec.id, marks: sectionMarks(placed, sec, sectionsOf(settings).find(x => sameSection(x, sec))?.hideHatch === true) });
    const c = cutting.get(sec.id); if (c) groups.push(c);
    onSheet.push({ id: sec.id, view: sec.view, placement: placed, projection: sec.projection });
    const ref: SectionRef = `section:${sec.id}`;
    for (const d of settings.dimensions) if (d.view === ref) {
      const r = resolveDimension({ [ref]: sec.projection }, d), shown = r.ok ? withShownText(r, meta.callout, p) : r;
      inSections.set(d.id, shown);
      if (!shown.ok) continue;
      const marks = dimensionMarks(placed, shown, p); if (d.basic) marks.push(...basicBox(marks));
      groups.push({ role: 'dimension', id: d.id, view: ref, marks });
    }
    const [x0, , x1, y1] = placed.box;
    let below = y1;
    for (const g of groups) if (g.role === 'dimension' && g.view === ref) for (const m of g.marks) for (const q of markPoints(m)) if (q[0] >= x0 - 2 && q[0] <= x1 + 2 && q[1] > below) below = q[1];
    groups.push({ role: 'label', marks: [{ kind: 'text', at: [(x0 + x1) / 2, below + 7], text: `SECTION ${sec.id}–${sec.id}`, size: ordinaryTextHeight(p), anchor: 'middle' }] });
  }
  const apart = apartSections(layout, views, settings, groups, onSheet, sections ?? [], cutting, p, meta.callout);
  groups.push(...apart.groups); onSheet.push(...apart.placed);
  for (const [id, r] of apart.resolved) inSections.set(id, r);
  for (const d of settings.dimensions) if (isSectionRef(d.view) && !inSections.has(d.id)) inSections.set(d.id, { ok: false, dim: d, reason: `Its section (${sectionLetter(d.view)}–${sectionLetter(d.view)}) is not on the sheet.` });
  const drawn = detailGroups(layout, views, settings, groups, onSheet, sections ?? [], p, meta.callout);
  groups.push(...drawn.groups);
  for (const [id, r] of drawn.resolved) inSections.set(id, r);
  const flatDrawn = flatPatternGroups(
    layout,
    settings,
    groups,
    onSheet,
    [...drawn.details.map(x => x.box), ...apart.boxes],
    meta.flatPatterns ?? [],
    p,
    meta.callout,
  );
  groups.push(...flatDrawn.groups);
  for (const [id, r] of flatDrawn.resolved) inSections.set(id, r);
  for (const d of settings.dimensions) {
    if (isFlatPatternRef(d.view) && !inSections.has(d.id)) {
      inSections.set(d.id, { ok: false, dim: d, reason: `Its flat pattern view (${flatPatternId(d.view)}) is not on the sheet.` });
    }
  }
  for (const f of attachedFrames) {
    const g = groups.find(x => x.role === 'dimension' && x.id === f.dim && x.view && !isViewId(x.view)), main = g?.marks.find((m): m is Extract<Mark, { kind: 'text' }> => m.kind === 'text');
    if (g && main) groups.push({ role: 'control', id: f.id, view: g.view, marks: frameMarks(main, f, p) });
  }
  const placedViews = { sections: onSheet, details: drawn.details.map(x => x.detail), flatPatterns: flatDrawn.placed.map(x => x.flatPattern) };
  for (const f of settings.frames ?? []) {
    if (f.dim !== undefined) continue;
    const placement = placementOf(layout, placedViews, f.view);
    if (!placement || placement.hidden || !projectionOf(views, placedViews, f.view)) continue;
    groups.push({ role: 'control', standaloneFrame: true, id: f.id, view: f.view, marks: frameMarksAt(toSheet(placement, f.place), f, p) });
  }
  const inViewsByDim = new Map<typeof settings.dimensions[number], Resolved>();
  for (const r of inViews) inViewsByDim.set(r.dim, r);
  const dimensions: Resolved[] = settings.dimensions.map(d => inSections.get(d.id) ?? inViewsByDim.get(d)!);
  const allInspectionResolved = resolveAllInspectionItems(views, settings, dimensions, p);
  const currentTableContent = (t: DrawingTable): TableContent | { error: string } => {
    if (t.from === 'inspection') return inspectionTableContent(allInspectionResolved, p, t.title);
    return meta.tableContent ? meta.tableContent(t, { resolved: dimensions, settings }) : { error: 'its source was not run for this sheet' };
  };
  const sc = settings.sheetContext;
  const welds = settings.weldSymbols && meta.welds?.length ? weldSymbols(layout, views, meta.welds, p.units === 'mm' && p.precision.mm === undefined ? undefined : lengthFormats(p).primary, sc ? { shown: sc.allViews, mine: v => sc.where[v] === sc.n, reportUnshown: sc.n === 1 } : undefined, ordinaryTextHeight(p)) : null;
  if (welds) groups.push(...welds.groups);
  const wantsAutoBendTable = flatDrawn.placed.length > 0
    && (settings.flatPatterns ?? []).some(fp => fp.includeBendTable === true)
    && !(settings.tables ?? []).some(t => t.from === 'bends');
  const tableSettings: DrawingSettings = wantsAutoBendTable
    ? { ...settings, tables: [...(settings.tables ?? []), { id: 'flat_bends_table', from: 'bends' }] }
    : settings;
  const pinned = (tableSettings.tables ?? []).filter(t => t.at).map(t => tableLayout(tableContentOf(t, currentTableContent, tableSettings).content, t.at!, t.corner ?? 'top-left', ordinaryTextHeight(p)).box as Rect);
  const detailBoxes = [...drawn.details.map(x => x.box), ...apart.boxes, ...flatDrawn.placed.map(x => x.box)];
  const balloons = settings.balloons && settings.sheetContext?.balloonsHere !== false && meta.bom?.lines.length ? balloonMarks(layout, views, meta.bom, [...takenOf(layout, groups, detailBoxes), ...pinned], meta.bodyFaces) : null;
  if (balloons) groups.push(...balloons.groups);
  const tables = tableGroups(layout, tableSettings, groups, currentTableContent, detailBoxes);
  groups.push(...tables.groups);
  const holeTables: ResolvedHoleTable[] = (settings.holeTables ?? []).map((ht): ResolvedHoleTable => {
    if (settings.scope?.kind === 'assembly') return { ok: false, table: ht, reason: 'Hole tables are not supported in assembly drawings.' };
    const v = layout.views[ht.view];
    if (v.hidden) return { ok: false, table: ht, reason: `Its view (${ht.view}) is not shown.` };
    if (v.breaks?.length) return { ok: false, table: ht, reason: 'Hole tables are not supported on a broken view.' };
    return resolveHoleTable(meta.doc, views[ht.view], ht, ht.view, p, meta.bodyMassSources);
  });
  const htTaken = takenOf(layout, groups, detailBoxes);
  for (const r of holeTables) {
    if (!r.ok) continue;
    const v = layout.views[r.table.view];
    groups.push({ role: 'view', holeTable: true, id: r.table.id, view: r.table.view, marks: holeTableViewMarks(v, r, p) });
    const textHeight = ordinaryTextHeight(p);
    let htLayout = holeTableSheetLayout(r, p, [layout.frame[0] + 6, layout.frame[3] - 6], 'bottom-left', textHeight);
    if (!r.table.at) {
      const free = roomIn(layout, htTaken, htLayout.box[2] - htLayout.box[0], htLayout.box[3] - htLayout.box[1]);
      if (free) htLayout = holeTableSheetLayout({ ...r, table: { ...r.table, at: free, corner: 'top-left' } }, p, free, 'top-left', textHeight);
    }
    htTaken.push(htLayout.box);
    groups.push({ role: 'table', holeTable: true, id: r.table.id, view: r.table.view, marks: htLayout.marks });
  }
  const revisionMarkers = resolveRevisionMarkers(settings);
  for (const rm of revisionMarkers) {
    if (!rm.ok || rm.marker.hidden) continue;
    groups.push({ role: 'note', revisionMarker: true, id: rm.marker.id, marks: revisionMarkerMarks(rm.marker) });
  }
  const inspectionItems = resolveInspectionItems(settings, dimensions, p);
  for (const ii of inspectionItems) {
    if (ii.status !== 'ok') continue;
    const dimGroup = groups.find(g => g.role === 'dimension' && g.id === ii.item.dim);
    const mainText = dimGroup?.marks.find((m): m is Extract<Mark, { kind: 'text' }> => m.kind === 'text');
    if (!dimGroup || !mainText) continue;
    const textW = textWidth(mainText.text, mainText.size, !!mainText.bold);
    const anchorX = mainText.anchor === 'start' ? mainText.at[0] + textW / 2 : mainText.anchor === 'end' ? mainText.at[0] - textW / 2 : mainText.at[0];
    const defaultOff: XY = ii.item.targetKey.startsWith('diameter:') ? [0, 4.5] : [0, -6];
    const off = ii.item.offset ?? defaultOff;
    groups.push({ role: 'note', inspectionItem: true, id: ii.item.id, view: dimGroup.view, marks: inspectionItemMarks([anchorX + off[0], mainText.at[1] + off[1]], ii.item.number) });
  }
  const edgeConditions: ResolvedEdgeCondition[] = (settings.edgeConditions ?? []).map((ec): ResolvedEdgeCondition => {
    if (settings.scope?.kind === 'assembly') return { ok: false, item: ec, code: 'EDGE_CONDITION_LOST', reason: 'Edge-condition symbols are not supported in assembly drawings.' };
    const v = layout.views[ec.view];
    if (v.hidden) return { ok: false, item: ec, code: 'EDGE_CONDITION_LOST', reason: `Its view (${ec.view}) is not shown.` };
    if (v.breaks?.length) return { ok: false, item: ec, code: 'EDGE_CONDITION_LOST', reason: 'Edge-condition symbols are not supported on a broken view.' };
    return resolveEdgeCondition(views[ec.view], ec, ec.view, p);
  });
  for (const ec of edgeConditions) {
    if (!ec.ok) continue;
    groups.push({ role: 'note', edgeCondition: true, id: ec.item.id, view: ec.item.view, marks: edgeConditionMarks(layout.views[ec.item.view], ec) });
  }
  placeShortLinearText(groups, dimensions, settings, layout, placedViews, p);
  const crossingBreaks = applyLinearCrossingBreaks(groups, dimensions, settings, layout);
  const clearanceScope = () => {
    try { const scope = drawingScopeOf(settings); return scope.kind === 'part' && scope.part === undefined && scope.body === undefined && !settings.balloons; }
    catch { return false; }
  };
  if (meta.svgSectionTextClearance === true && clearanceScope()) {
    for (const sec of sections ?? []) {
      const authored = sectionsOf(settings).filter(s => s.id === sec.id), placed = onSheet.filter(s => s.id === sec.id);
      const sectionGroups = groups.filter(g => g.role === 'section' && g.id === sec.id && g.view === undefined);
      if ((sections ?? []).filter(s => s.id === sec.id).length !== 1 || authored.length !== 1 || !sameSection(authored[0], sec) || placed.length !== 1 || sectionGroups.length !== 1) continue;
      const unsupported = (s: DrawingSection) => !!(s.dir || s.half || s.steps || s.along || s.removed || s.revolved || s.hideHatch);
      if (unsupported(sec) || unsupported(authored[0]) || placed[0].placement.breaks || layout.views[sec.view].breaks) continue;
      if (sec.ringBodies && (sec.ringBodies.length !== sec.rings.length || sec.ringBodies.some(b => !Number.isInteger(b) || b < 0) || new Set(sec.ringBodies).size !== 1)) continue;
      const group = sectionGroups[0], hatches = group.marks.filter((m): m is Extract<Mark, { kind: 'hatch' }> => m.kind === 'hatch');
      if (hatches.length !== 1) continue;
      const hatchMark = hatches[0], boxes: XY[][] = [], ref = `section:${sec.id}`;
      for (const resolved of dimensions) {
        if (!resolved?.ok || resolved.dim.view !== ref || resolved.kind !== 'linear' || resolved.dim.basic) continue;
        if (settings.dimensions.filter(d => d.id === resolved.dim.id).length !== 1) continue;
        const labels = groups.filter(g => g.role === 'dimension' && g.id === resolved.dim.id && g.view === ref);
        if (labels.length !== 1) continue;
        const texts = labels[0].marks.filter((m): m is Extract<Mark, { kind: 'text' }> => m.kind === 'text');
        const quads = texts.map(text => hatchTextExclusion(text, PENS[hatchMark.pen].width));
        if (quads.length && quads.every((q): q is XY[] => q !== null)) boxes.push(...quads);
      }
      if (boxes.length) group.marks = group.marks.map(m => m === hatchMark ? { ...hatchMark, svgTextExclusions: boxes } : m);
    }
  }
  return {
    size: [W, H], groups, dimensions,
    ...(arcCenterlines.length ? { arcCenterlines } : {}),
    ...(centerMarkGroups.length ? { centerMarkGroups } : {}),
    ...(bisectorCenterlines.length ? { bisectorCenterlines } : {}),
    ...(virtualSharps.length ? { virtualSharps } : {}),
    ...(centerOfMass.length ? { centerOfMass } : {}),
    ...(ordinateGroups.length ? { ordinateGroups } : {}),
    ...(baselineGroups.length ? { baselineGroups } : {}),
    ...(holeTables.length ? { holeTables } : {}),
    ...(revisionMarkers.length ? { revisionMarkers } : {}),
    ...(inspectionItems.length ? { inspectionItems } : {}),
    ...(edgeConditions.length ? { edgeConditions } : {}),
    ...(crossingBreaks.length ? { crossingBreaks } : {}),
    ...(settings.standard ? { standard: settings.standard } : {}),
    ...(hasUnitSettings(p) ? { units: { units: p.units, dual: p.dual, precision: p.precision, ...(p.inchFraction !== undefined ? { inchFraction: p.inchFraction } : {}) } } : {}),
    ...(tables.placed.length ? { tables: tables.placed } : {}),
    ...(welds ? { welds: { placed: welds.placed, unshown: welds.unshown } } : {}),
    ...(balloons ? { balloons: { placed: balloons.placed, unclear: balloons.unclear, noEdge: balloons.noEdge } } : {}),
    ...(onSheet.length ? { sections: onSheet } : {}),
    ...(drawn.details.length ? { details: drawn.details.map(x => x.detail) } : {}),
    ...(drawn.missing.length ? { detailsMissing: drawn.missing } : {}),
    ...(flatDrawn.placed.length ? { flatPatterns: flatDrawn.placed.map(x => x.flatPattern) } : {}),
    ...(flatDrawn.missing.length ? { flatPatternsMissing: flatDrawn.missing } : {}),
    ...(apart.missing.length ? { sectionsMissing: apart.missing } : {}),
  };
}
