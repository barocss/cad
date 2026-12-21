import { readNoteTarget } from './noteTargets';
// A 2D drawing of the part: settings kept in the document (doc.drawing), the views projected from the
// part's B-rep by the kernel's hidden-line projection, and dimensions that refer to model edges by
// their persistent names (so they keep measuring the part as it changes).
import type { BrepProjection } from '@barocss/cad';
import type { Sig, Vec3 } from '../doc/refTypes';
export type { Vec3 };
import type {
  ArcLengthDimensionData,
  BaselineAxis,
  CentreRef,
  ChamferDimensionData,
  CircleSeparationDimensionData,
  CircleSeparationMode,
  CsvTableSource,
  CylinderDiameterDimensionData,
  CylinderFaceRef,
  DetailRef,
  DetailShape,
  DimPoint,
  DimView,
  DrawingArcCenterline,
  DrawingBaselineGroup,
  DrawingBaselineMember,
  DrawingBisectorCenterline,
  DrawingBreak,
  DrawingCenterMarkGroup,
  DrawingCenterOfMass,
  DrawingDatum,
  DrawingDatumTarget,
  DrawingDetail,
  DrawingDimension,
  DrawingEdgeCondition,
  DrawingFace,
  DrawingFaceRef,
  DrawingFlatPatternView,
  DrawingFrame,
  DrawingHoleTable,
  DrawingHoleTableMember,
  DrawingInspectionBaseline,
  DrawingInspectionItem,
  DrawingInspectionSnapshotEntry,
  DrawingNote,
  DrawingOrdinateGroup,
  DrawingOrdinateMember,
  DrawingOverlayPosition,
  DrawingRevision,
  DrawingRevisionMarker,
  DrawingSection,
  DrawingSettings,
  DrawingSheet,
  DrawingTable,
  DrawingTitleBlock,
  DrawingViewState,
  DrawingVirtualSharp,
  EdgeConditionDirection,
  EdgeConditionSign,
  EdgeRef,
  FamilyTableConfig,
  FlatPatternRef,
  FlatPatternRotationDeg,
  ForeshortenedRadius,
  LinearArrowPlacement,
  LinearArrowSide,
  LinearCrossingBreak,
  LinearCrossingBreakTarget,
  LinearExtensionJog,
  NoteTarget,
  OrdinateAxis,
  PictorialViewId,
  RadialThicknessDimensionData,
  RoomSide,
  SectionHalf,
  SectionRef,
  SectionRemoved,
  SectionStep,
  SectionViewId,
  SheetContext,
  SheetViewId,
  StandardViewId,
  TableCorner,
  Tolerance,
  UnitPrecision,
  UnitSettings,
  ViewId,
  ViewRoom,
  XY,
} from '../doc/drawingTypes';
export type {
  ArcLengthDimensionData,
  BaselineAxis,
  CentreRef,
  ChamferDimensionData,
  CircleSeparationDimensionData,
  CircleSeparationMode,
  CsvTableSource,
  CylinderDiameterDimensionData,
  CylinderFaceRef,
  DetailRef,
  DetailShape,
  DimPoint,
  DimView,
  DrawingArcCenterline,
  DrawingBaselineGroup,
  DrawingBaselineMember,
  DrawingBisectorCenterline,
  DrawingBreak,
  DrawingCenterMarkGroup,
  DrawingCenterOfMass,
  DrawingDatum,
  DrawingDatumTarget,
  DrawingDetail,
  DrawingDimension,
  DrawingEdgeCondition,
  DrawingFaceRef,
  DrawingFlatPatternView,
  DrawingFrame,
  DrawingHoleTable,
  DrawingHoleTableMember,
  DrawingInspectionBaseline,
  DrawingInspectionItem,
  DrawingInspectionSnapshotEntry,
  DrawingNote,
  DrawingOrdinateGroup,
  DrawingOrdinateMember,
  DrawingOverlayPosition,
  DrawingRevision,
  DrawingRevisionMarker,
  DrawingSection,
  DrawingSettings,
  DrawingSheet,
  DrawingTable,
  DrawingTitleBlock,
  DrawingViewState,
  DrawingVirtualSharp,
  EdgeConditionDirection,
  EdgeConditionSign,
  EdgeRef,
  FamilyTableConfig,
  FlatPatternRef,
  FlatPatternRotationDeg,
  ForeshortenedRadius,
  LinearArrowPlacement,
  LinearArrowSide,
  LinearCrossingBreak,
  LinearCrossingBreakTarget,
  LinearExtensionJog,
  NoteTarget,
  OrdinateAxis,
  PictorialViewId,
  RadialThicknessDimensionData,
  RoomSide,
  SectionHalf,
  SectionRef,
  SectionRemoved,
  SectionStep,
  SectionViewId,
  SheetContext,
  SheetViewId,
  StandardViewId,
  TableCorner,
  Tolerance,
  ViewId,
  ViewRoom,
  XY,
};
import type { TableColumn } from '../doc/tableTypes';
export type { TableCell, TableColumn } from '../doc/tableTypes';
import { isVec3, isFiniteNum as finiteNum } from '../util/guards';
import { readDetails } from './detail';
import { readFlatPatternViews } from './flatPatternView';
import { readBreaks } from './breaks';
import { MAX_PRECISION, inchFractionOk } from './standard';
import { foreshortenOk, isOrthographicView } from './foreshorten';
import { readDatums } from './datums';
import { readDatumTargets } from './datumTargets';
import { readFrames } from './controls';
import { readTitleBlock, readRevisions } from './metadata';
import { readSheets } from './sheets';
import { readDrawingViewStates } from './viewState';

import { ALL_VIEW_IDS, PICTORIAL_VIEW_IDS, VIEW_IDS, annotatedDetailLetters, baseViewOf, detailLetter, flatPatternId, isDetailRef, isDimView, isFlatPatternRef, isPictorialView, isSectionRef, isSheetViewId, isViewId, nextSectionId, reservedDetailLetters, reservedSectionLetters, sectionLetter, sectionsOf, withSections } from './viewIds';
export { ALL_VIEW_IDS, PICTORIAL_VIEW_IDS, VIEW_IDS, annotatedDetailLetters, baseViewOf, detailLetter, flatPatternId, isDetailRef, isDimView, isFlatPatternRef, isPictorialView, isSectionRef, isSheetViewId, isViewId, nextSectionId, reservedDetailLetters, reservedSectionLetters, sectionLetter, sectionsOf, withSections };

export const DEFAULT_CROSSING_BREAK_GAP = 2;
export const MIN_CROSSING_BREAK_GAP = 1;
export const MAX_CROSSING_BREAK_GAP = 10;

export const DEFAULT_EXTENSION_JOG_OFFSET = -4;
export const MIN_EXTENSION_JOG_OFFSET = 1;
export const MAX_EXTENSION_JOG_OFFSET = 40;
export const DEFAULT_EXTENSION_JOG_AT = 0.5;
export const MIN_EXTENSION_JOG_AT = 0.2;
export const MAX_EXTENSION_JOG_AT = 0.8;

export function extensionJogOffsetOk(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && Math.abs(value) >= MIN_EXTENSION_JOG_OFFSET && Math.abs(value) <= MAX_EXTENSION_JOG_OFFSET;
}

export function extensionJogAtOk(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= MIN_EXTENSION_JOG_AT && value <= MAX_EXTENSION_JOG_AT;
}

/** Persist only verified endpoint role ('a' | 'b'), bounded nonzero sheet-mm offset, and optional normalized position. */
export function readLinearExtensionJog(raw: unknown): LinearExtensionJog | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.side !== 'a' && r.side !== 'b') return undefined;
  if (!extensionJogOffsetOk(r.offset)) return undefined;
  if (r.at !== undefined && !extensionJogAtOk(r.at)) return undefined;
  const offset = Math.round(r.offset * 1000) / 1000;
  const at = r.at !== undefined ? Math.round(r.at * 1000) / 1000 : undefined;
  return { side: r.side, offset, ...(at !== undefined && Math.abs(at - DEFAULT_EXTENSION_JOG_AT) > 1e-6 ? { at } : {}) };
}

export function crossingBreakGapOk(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= MIN_CROSSING_BREAK_GAP && value <= MAX_CROSSING_BREAK_GAP;
}

/** Persist only verified target identity and bounded sheet-mm gap; rejects NaN, non-positive gaps, and incomplete targets. */
export function readLinearCrossingBreak(raw: unknown): LinearCrossingBreak | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.over !== 'string' || !r.over) return undefined;
  const gap = r.gap === undefined ? DEFAULT_CROSSING_BREAK_GAP : r.gap;
  if (!crossingBreakGapOk(gap)) return undefined;
  const target = r.target as Record<string, unknown> | undefined;
  if (!target || typeof target !== 'object' || Array.isArray(target)) return undefined;
  if (target.id !== r.over) return undefined;
  if (target.orient !== 'horizontal' && target.orient !== 'vertical' && target.orient !== 'aligned') return undefined;
  if (typeof target.aEdge !== 'string' || !target.aEdge || typeof target.bEdge !== 'string' || !target.bEdge) return undefined;
  return {
    over: r.over,
    gap: Math.round(gap * 1000) / 1000,
    target: { id: target.id, orient: target.orient, aEdge: target.aEdge, bEdge: target.bEdge },
  };
}

/** Persist only explicit, valid A/B overrides; a missing endpoint follows Auto. */
export function readLinearArrowPlacement(raw: unknown): LinearArrowPlacement | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const { a, b } = raw as Record<string, unknown>;
  const placement: LinearArrowPlacement = { ...(a === 'inside' || a === 'outside' ? { a } : {}), ...(b === 'inside' || b === 'outside' ? { b } : {}) };
  return placement.a || placement.b ? placement : undefined;
}

export { nextRevision } from '../util/revision';
/** A short fingerprint of a model's features (FNV-1a over their JSON). */
export function modelPrint(nodes: unknown): string {
  let h = 0x811c9dc5; for (const ch of JSON.stringify(nodes)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
/** Presentation only; no aligned, partial or alternate section forms in this first scope. */
export const sectionHatchVisibilitySupported = (s: DrawingSection): boolean => ['front', 'top', 'right'].includes(s.view) && !s.dir && !s.half && !s.steps && !s.along && !s.removed && !s.revolved;
/** Whether two sections are the same cut: letter, view, place, (an aligned one's) direction, (DR-3) its half or steps, and (DR-4) its form — a removed one's place and scale aside. */
export const sameSection = (a: DrawingSection, b: DrawingSection): boolean => a.id === b.id && a.view === b.view && a.at === b.at && JSON.stringify(a.dir ?? null) === JSON.stringify(b.dir ?? null)
  && JSON.stringify(a.half ?? null) === JSON.stringify(b.half ?? null) && JSON.stringify(a.steps ?? null) === JSON.stringify(b.steps ?? null) && (a.along ?? 'horizontal') === (b.along ?? 'horizontal')
  && !a.removed === !b.removed && !a.revolved === !b.revolved;
/** DR-4: a removed section's options as given: an optional sheet point and an optional scale in (0, 1000]. */
export const removedOk = (r: unknown): r is SectionRemoved => { const x = r as SectionRemoved; return !!x && typeof x === 'object' && !Array.isArray(x) && (x.at === undefined || (Array.isArray(x.at) && x.at.length === 2 && x.at.every(finiteNum))) && (x.scale === undefined || (finiteNum(x.scale) && x.scale > 0 && x.scale <= 1000)); };
/** DR-4: the form a section is drawn in (full is every other: a plain, half, offset or aligned section in its row). */
export const sectionForm = (s: Pick<DrawingSection, 'removed' | 'revolved'>): 'full' | 'removed' | 'revolved' => s.removed ? 'removed' : s.revolved ? 'revolved' : 'full';
/** DR-3: a half section's centreline as given, or null. */
export const halfOk = (h: unknown): h is SectionHalf => { const x = h as SectionHalf; return !!x && (x.line === 'vertical' || x.line === 'horizontal') && finiteNum(x.at) && (x.cut === 'after' || x.cut === 'before'); };
/** DR-3: an offset section's steps as given: one to 20, finite, `past` strictly increasing. */
export const stepsOk = (st: unknown): st is SectionStep[] => Array.isArray(st) && st.length >= 1 && st.length <= 20 && st.every((x, k) => !!x && finiteNum(x.past) && finiteNum(x.at) && (k === 0 || x.past > st[k - 1].past));
/** A direction an aligned section may have: three finite numbers, not all zero. */
export const sectionDirOk = (d: unknown): d is [number, number, number] => isVec3(d) && Math.hypot(d[0], d[1], d[2]) > 1e-9;
export const SECTION_VIEWS: readonly SectionViewId[] = ['front', 'top', 'right'];

export const ROOM_SIDES: readonly RoomSide[] = ['above', 'below', 'left', 'right'];

export const defaultDrawing = (): DrawingSettings => ({ sheet: 'A4', projection: 'third', hidden: true, dimensions: [] });

/** A saved section list: each with a letter (A–Z, two at most), a principal view and a finite position, letters unique; none valid, none. */
function readSections(raw: unknown): DrawingSection[] | null {
  if (!Array.isArray(raw)) return null;
  const out: DrawingSection[] = [];
  for (const x of raw) if (x && typeof x.id === 'string' && /^[A-Z]{1,2}$/.test(x.id) && SECTION_VIEWS.includes(x.view) && typeof x.at === 'number' && Number.isFinite(x.at) && !out.some(o => o.id === x.id) && (x.dir === undefined || sectionDirOk(x.dir))) {
    // (DR-3: a half or the steps kept when valid and the section principal; never both.)
    const half = !x.dir && halfOk(x.half) ? { line: x.half.line, at: x.half.at, cut: x.half.cut } as SectionHalf : null, steps = !x.dir && !half && stepsOk(x.steps) ? x.steps.map((st: SectionStep) => ({ past: st.past, at: st.at })) : null;
    // (DR-4: removed on a plain or aligned section, revolved on a plain principal one; never with a half or steps.)
    const removed = !half && !steps && removedOk(x.removed) ? { ...(x.removed.at ? { at: [x.removed.at[0], x.removed.at[1]] as XY } : {}), ...(x.removed.scale !== undefined ? { scale: x.removed.scale } : {}) } : null;
    const revolved = !half && !steps && !removed && !x.dir && x.revolved === true;
    out.push({ id: x.id, view: x.view, at: x.at, ...(x.dir ? { dir: [x.dir[0], x.dir[1], x.dir[2]] as [number, number, number] } : {}), ...(half ? { half } : {}), ...(steps ? { steps, ...(x.along === 'vertical' ? { along: 'vertical' as const } : {}) } : {}), ...(removed ? { removed } : {}), ...(revolved ? { revolved: true as const } : {}), ...(x.hideHatch === true && sectionHatchVisibilitySupported(x) ? { hideHatch: true as const } : {}) });
  }
  return out.length ? out : null;
}
/** Decimal places kept where each is a whole number 0 to 6 (mm then inch); none valid: none. */
export function manualDecimalDimension(dim: { kind?: unknown; view?: unknown; auto?: unknown; mode?: unknown }): boolean {
  return dim.auto === undefined && isDimView(dim.view) && isOrthographicView(dim.view)
    && (dim.kind === 'linear' || (dim.kind === 'angle' && dim.mode === undefined));
}

/** Special display styles keep their own formatting. The saved decimal choice can become active again. */
export function dimensionDecimalsAvailable(dim: DrawingDimension, settings: UnitSettings & Pick<DrawingSettings, 'frames' | 'scope'>): boolean {
  return manualDecimalDimension(dim) && !dim.tol && !dim.basic && dim.count === undefined
    && settings.scope?.kind !== 'assembly' && !settings.frames?.some(frame => frame.dim === dim.id)
    && !settings.dual && !(settings.units === 'inch' && settings.inchFraction !== undefined);
}

export const precisionOk = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= MAX_PRECISION;
function readPrecision(raw: unknown): UnitPrecision | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { mm, inch } = raw as Record<string, unknown>, out: UnitPrecision = {};
  if (precisionOk(mm)) out.mm = mm;
  if (precisionOk(inch)) out.inch = inch;
  return out.mm === undefined && out.inch === undefined ? null : out;
}
/** Reads drawing settings from a saved file, keeping what is valid. */
export function readDrawing(raw: unknown): DrawingSettings {
  const d = defaultDrawing(), r = (raw ?? {}) as Partial<DrawingSettings>;
  return {
    sheet: r.sheet === 'A3' ? 'A3' : d.sheet,
    ...(r.scope !== undefined ? { scope: r.scope } : {}),
    ...(typeof r.configurationRowId === 'string' && r.configurationRowId.trim() ? { configurationRowId: r.configurationRowId.trim() } : {}),
    ...(typeof r.configuration === 'string' && r.configuration.trim() ? { configuration: r.configuration.trim() } : {}),
    ...(typeof r.scale === 'number' && r.scale > 0 ? { scale: r.scale } : {}),
    projection: r.projection === 'first' ? 'first' : 'third',
    ...(r.standard === 'iso' || r.standard === 'asme' ? { standard: r.standard } : {}),
    ...(r.units === 'inch' ? { units: 'inch' as const } : {}),
    ...(r.dual === true ? { dual: true } : {}),
    ...(readPrecision(r.precision) ? { precision: readPrecision(r.precision)! } : {}),
    ...(inchFractionOk(r.inchFraction) ? { inchFraction: r.inchFraction } : {}),
    hidden: r.hidden !== false,
    ...(r.centers === false ? { centers: false } : {}),
    ...(r.tangent === true ? { tangent: true } : {}),
    ...(r.weldSymbols === true ? { weldSymbols: true } : {}),
    ...(r.balloons === true ? { balloons: true } : {}),
    ...(r.section && typeof r.section.y === 'number' && Number.isFinite(r.section.y) ? { section: { y: r.section.y } } : {}),
    ...(readSections(r.sections) ? { sections: readSections(r.sections)! } : {}),
    ...(readDetails(r.details) ? { details: readDetails(r.details)! } : {}),
    ...(readFlatPatternViews(r.flatPatterns) ? { flatPatterns: readFlatPatternViews(r.flatPatterns)! } : {}),
    ...(readBreaks(r.breaks) ? { breaks: readBreaks(r.breaks)! } : {}),
    ...(readTitleBlock(r.titleBlock) ? { titleBlock: readTitleBlock(r.titleBlock)! } : {}),
    ...(readRevisions(r.revisions).length ? { revisions: readRevisions(r.revisions) } : {}),
    ...(typeof r.title === 'string' && r.title ? { title: r.title } : {}),
    ...(typeof r.revision === 'string' && r.revision ? { revision: r.revision.slice(0, 6) } : {}),
    ...(typeof r.revisedModel === 'string' ? { revisedModel: r.revisedModel } : {}),
    dimensions: Array.isArray(r.dimensions) ? r.dimensions.filter(x => x && typeof x.id === 'string' && isDimView(x.view) && (x.kind !== 'pcd' || ringOk(x.ring)) && (x.kind !== 'arc-length' || (x.auto !== true && isOrthographicView(x.view) && isXY(x.place) && edgeRefOk((x as { arc?: unknown }).arc))) && (x.kind !== 'chamfer' || (x.auto !== true && isOrthographicView(x.view) && isXY(x.place) && edgeRefOk((x as { chamfer?: unknown }).chamfer) && edgeRefOk((x as { adjacent?: unknown }).adjacent))) && (x.kind !== 'radial-thickness' || (x.auto !== true && isOrthographicView(x.view) && isXY(x.place) && edgeRefOk((x as { first?: unknown }).first) && edgeRefOk((x as { second?: unknown }).second))) && (x.kind !== 'cylinder-diameter' || (x.auto !== true && isOrthographicView(x.view) && isXY(x.place) && cylinderFaceRefOk((x as { cylinder?: unknown }).cylinder))) && (x.kind !== 'circle-separation' || (x.auto !== true && isOrthographicView(x.view) && isXY(x.place) && ((x as { mode?: unknown }).mode === 'min' || (x as { mode?: unknown }).mode === 'max') && edgeRefOk((x as { first?: unknown }).first) && edgeRefOk((x as { second?: unknown }).second))) && (x.kind !== 'linear' || ((x.a?.at !== 'pcd' || ringOk(x.a.ring)) && (x.b?.at !== 'pcd' || ringOk(x.b.ring)) && (x.a?.at !== 'virtual-sharp' || (isOrthographicView(x.view) && edgeRefOk(x.a) && edgeRefOk(x.a.second))) && (x.b?.at !== 'virtual-sharp' || (isOrthographicView(x.view) && edgeRefOk(x.b) && edgeRefOk(x.b.second))) && (x.a?.at !== 'com' || (isOrthographicView(x.view) && comPointOk(x.a))) && (x.b?.at !== 'com' || (isOrthographicView(x.view) && comPointOk(x.b)))))).map(x => {
      const { tol, count, auto, basic, foreshorten, arrowPlacement, crossingBreak, extensionJog, displayDecimals, template, ...rest } = x as DrawingDimension & { foreshorten?: unknown; arrowPlacement?: unknown; crossingBreak?: unknown; extensionJog?: unknown }; const t = x.kind === 'chamfer' ? null : readTolerance(tol);
      const arrows = x.kind === 'linear' && auto !== true && isOrthographicView(x.view) ? readLinearArrowPlacement(arrowPlacement) : undefined;
      const cBreak = x.kind === 'linear' && auto !== true && isOrthographicView(x.view) ? readLinearCrossingBreak(crossingBreak) : undefined;
      const extJog = x.kind === 'linear' && auto !== true && isOrthographicView(x.view) ? readLinearExtensionJog(extensionJog) : undefined;
      const fs = x.kind === 'radius' && auto !== true && isOrthographicView(x.view) && foreshortenOk(foreshorten)
        ? { origin: [foreshorten.origin[0], foreshorten.origin[1]] as XY } : null;
      const allowCount = x.kind !== 'chamfer' && Number.isInteger(count) && count! >= 2 && count! <= 999;
      const allowBasic = x.kind !== 'chamfer' && basic === true;
      const decimals = manualDecimalDimension(x) && precisionOk(displayDecimals) ? { displayDecimals } : {};
      const cleanTemplate = typeof template === 'string' && template.trim() && template.trim().length <= 80 && !/[\x00-\x1f\x7f]/.test(template.trim()) ? template.trim() : undefined;
      return { ...rest, ...(t ? { tol: t } : {}), ...(allowCount ? { count } : {}), ...(auto === true ? { auto: true } : {}), ...(allowBasic ? { basic: true } : {}), ...(fs ? { foreshorten: fs } : {}), ...(arrows ? { arrowPlacement: arrows } : {}), ...(cBreak ? { crossingBreak: cBreak } : {}), ...(extJog ? { extensionJog: extJog } : {}), ...decimals, ...(cleanTemplate ? { template: cleanTemplate } : {}) } as DrawingDimension;
    }) : [],
    ...(Array.isArray(r.views) && r.views.includes('front') && r.views.includes('top') ? { views: ALL_VIEW_IDS.filter(v => r.views!.includes(v)) } : {}),
    ...(readDrawingViewStates(r.viewStates) ? { viewStates: readDrawingViewStates(r.viewStates)! } : {}),
    ...(readRoom(r.room) ? { room: readRoom(r.room)! } : {}),
    ...(readViewOffsets(r.viewOffsets) ? { viewOffsets: readViewOffsets(r.viewOffsets)! } : {}),
    ...(readSheets(r.sheets).length ? { sheets: readSheets(r.sheets) } : {}),
    ...(r.orientation === 'x+' || r.orientation === 'y+' || r.orientation === 'x-' ? { orientation: r.orientation } : {}),
    ...(r.tolerancing === 'geometric' ? { tolerancing: 'geometric' as const } : {}),
    ...(readDatums(r.datums).length ? { datums: readDatums(r.datums) } : {}),
    ...(readDatumTargets(r.datumTargets).length ? { datumTargets: readDatumTargets(r.datumTargets) } : {}),
    ...(readFrames(r.frames).length ? { frames: readFrames(r.frames) } : {}),
    ...(readArcCenterlines(r.arcCenterlines).length ? { arcCenterlines: readArcCenterlines(r.arcCenterlines) } : {}),
    ...(readCenterMarkGroups(r.centerMarkGroups).length ? { centerMarkGroups: readCenterMarkGroups(r.centerMarkGroups) } : {}),
    ...(readBisectorCenterlines(r.bisectorCenterlines).length ? { bisectorCenterlines: readBisectorCenterlines(r.bisectorCenterlines) } : {}),
    ...(readVirtualSharps(r.virtualSharps).length ? { virtualSharps: readVirtualSharps(r.virtualSharps) } : {}),
    ...(readCenterOfMass(r.centerOfMass).length ? { centerOfMass: readCenterOfMass(r.centerOfMass) } : {}),
    ...(readOrdinateGroups(r.ordinateGroups).length ? { ordinateGroups: readOrdinateGroups(r.ordinateGroups) } : {}),
    ...(readBaselineGroups(r.baselineGroups).length ? { baselineGroups: readBaselineGroups(r.baselineGroups) } : {}),
    ...(readHoleTables(r.holeTables).length ? { holeTables: readHoleTables(r.holeTables) } : {}),
    ...(readRevisionMarkers(r.revisionMarkers).length ? { revisionMarkers: readRevisionMarkers(r.revisionMarkers) } : {}),
    ...(readInspectionItems(r.inspectionItems).length ? { inspectionItems: readInspectionItems(r.inspectionItems) } : {}),
    ...(readInspectionBaselines(r.inspectionBaselines).length ? { inspectionBaselines: readInspectionBaselines(r.inspectionBaselines) } : {}),
    ...(readEdgeConditions(r.edgeConditions).length ? { edgeConditions: readEdgeConditions(r.edgeConditions) } : {}),
    ...(Array.isArray(r.notes) && r.notes.some(isNote) ? { notes: r.notes.filter(isNote).map(n => ({ id: n.id, text: n.text, at: [n.at[0], n.at[1]] as XY, ...(n.leader && ALL_VIEW_IDS.includes(n.leader.view) && isXY(n.leader.at) ? { leader: { view: n.leader.view, at: [n.leader.at[0], n.leader.at[1]] as XY, ...(Object.hasOwn(n.leader, 'target') ? { target: readNoteTarget(n.leader.target) } : {}) } } : {}), ...(typeof n.sheet === 'string' && /^[A-Za-z0-9_-]{1,16}$/.test(n.sheet) ? { sheet: n.sheet } : {}) })) } : {}),
    ...(readTables(r.tables).length ? { tables: readTables(r.tables) } : {}),
  };
}

/** Room kept where it is a number of sheet mm from 0 to 200, by a known view and side. */
function readRoom(raw: unknown): ViewRoom | null {
  if (!raw || typeof raw !== 'object') return null;
  const out: ViewRoom = {};
  const keys = [...ALL_VIEW_IDS, ...Object.keys(raw as Record<string, unknown>).filter(isSectionRef)];
  for (const v of keys) {
    const sides = (raw as Record<string, unknown>)[v];
    if (!sides || typeof sides !== 'object') continue;
    for (const k of ROOM_SIDES) {
      const x = (sides as Record<string, unknown>)[k];
      if (typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 200) {
        ((out as Record<string, Partial<Record<(typeof ROOM_SIDES)[number], number>>>)[v] ??= {})[k] = x;
      }
    }
  }
  return Object.keys(out).length ? out : null;
}

/** Per-view sheet translation offsets (sheet mm) kept for known views when finite and non-zero. */
function readViewOffsets(raw: unknown): Partial<Record<SheetViewId, XY>> | null {
  if (!raw || typeof raw !== 'object') return null;
  const out: Partial<Record<SheetViewId, XY>> = {};
  for (const v of ALL_VIEW_IDS) {
    const pair = (raw as Record<string, unknown>)[v];
    if (!isXY(pair)) continue;
    const dx = Math.round(pair[0] * 10) / 10 || 0;
    const dy = Math.round(pair[1] * 10) / 10 || 0;
    if (Math.abs(dx) > 500 || Math.abs(dy) > 500 || (dx === 0 && dy === 0)) continue;
    out[v] = [dx, dy];
  }
  return Object.keys(out).length ? out : null;
}
/** A pitch circle's members: three or more holes, each by an edge name and a point. */
const ringOk = (ring: unknown): boolean => Array.isArray(ring) && ring.length >= 3 && ring.length <= 360 && ring.every(m => m && typeof m.edge === 'string' && Array.isArray(m.near) && m.near.length === 3);
/** Strict validation for a persisted geometry signature (`Sig`). */
export function sigOk(raw: unknown): raw is Sig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const s = raw as Partial<Sig>;
  if (typeof s.k !== 'string' || !s.k.trim()) return false;
  if (!isVec3(s.p)) return false;
  if (s.d !== undefined && !isVec3(s.d)) return false;
  if (!finiteNum(s.s)) return false;
  if (s.r !== undefined && !finiteNum(s.r)) return false;
  if (s.n !== undefined && !finiteNum(s.n)) return false;
  return true;
}
function copySig(sig: Sig): Sig {
  return {
    k: sig.k,
    p: [sig.p[0], sig.p[1], sig.p[2]],
    ...(sig.d !== undefined ? { d: [sig.d[0], sig.d[1], sig.d[2]] as Vec3 } : {}),
    s: sig.s,
    ...(sig.r !== undefined ? { r: sig.r } : {}),
    ...(sig.n !== undefined ? { n: sig.n } : {}),
  };
}
const edgeRefOk = (ref: unknown): ref is EdgeRef => !!ref && typeof ref === 'object' && !Array.isArray(ref)
  && typeof (ref as EdgeRef).edge === 'string' && !!(ref as EdgeRef).edge
  && isVec3((ref as EdgeRef).near)
  && ((ref as EdgeRef).sig === undefined || sigOk((ref as EdgeRef).sig));
function copyEdgeRef(ref: EdgeRef): EdgeRef {
  return {
    edge: ref.edge,
    near: [ref.near[0], ref.near[1], ref.near[2]],
    ...(ref.sig !== undefined && sigOk(ref.sig) ? { sig: copySig(ref.sig) } : {}),
    ...(typeof ref.was === 'string' ? { was: ref.was } : {}),
  };
}
function readArcCenterlines(raw: unknown): DrawingArcCenterline[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: DrawingArcCenterline[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const x = item as Partial<DrawingArcCenterline>;
    if (typeof x.id !== 'string' || !x.id.trim() || seen.has(x.id)) continue;
    if (!x.view || !SECTION_VIEWS.includes(x.view)) continue;
    if (!edgeRefOk(x.first) || !edgeRefOk(x.second)) continue;
    seen.add(x.id);
    out.push({ id: x.id, view: x.view, first: copyEdgeRef(x.first), second: copyEdgeRef(x.second) });
  }
  return out;
}
function readCenterMarkGroups(raw: unknown): DrawingCenterMarkGroup[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: DrawingCenterMarkGroup[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const x = item as Partial<DrawingCenterMarkGroup>;
    if (typeof x.id !== 'string' || !x.id.trim() || seen.has(x.id)) continue;
    if (x.kind !== 'linear') continue;
    if (!x.view || !SECTION_VIEWS.includes(x.view)) continue;
    if (typeof x.connectingLines !== 'boolean') continue;
    if (!Array.isArray(x.members) || x.members.length < 3 || x.members.length > 32) continue;
    if (!x.members.every(edgeRefOk)) continue;
    const memberKeys = new Set<string>();
    let hasDuplicate = false;
    for (const m of x.members) {
      const key = `${m.edge}|${m.near[0]}|${m.near[1]}|${m.near[2]}`;
      if (memberKeys.has(key)) { hasDuplicate = true; break; }
      memberKeys.add(key);
    }
    if (hasDuplicate) continue;
    seen.add(x.id);
    out.push({ id: x.id, kind: 'linear', view: x.view, members: x.members.map(copyEdgeRef), connectingLines: x.connectingLines });
  }
  return out;
}
function readBisectorCenterlines(raw: unknown): DrawingBisectorCenterline[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: DrawingBisectorCenterline[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const x = item as Partial<DrawingBisectorCenterline>;
    if (typeof x.id !== 'string' || !x.id.trim() || seen.has(x.id)) continue;
    if (!x.view || !SECTION_VIEWS.includes(x.view)) continue;
    if (!edgeRefOk(x.first) || !edgeRefOk(x.second)) continue;
    if (x.first.edge === x.second.edge && x.first.near[0] === x.second.near[0] && x.first.near[1] === x.second.near[1] && x.first.near[2] === x.second.near[2]) continue;
    seen.add(x.id);
    out.push({ id: x.id, view: x.view, first: copyEdgeRef(x.first), second: copyEdgeRef(x.second) });
  }
  return out;
}
function readVirtualSharps(raw: unknown): DrawingVirtualSharp[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: DrawingVirtualSharp[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const x = item as Partial<DrawingVirtualSharp>;
    if (typeof x.id !== 'string' || !x.id.trim() || seen.has(x.id)) continue;
    if (!x.view || !SECTION_VIEWS.includes(x.view)) continue;
    if (!edgeRefOk(x.first) || !edgeRefOk(x.second)) continue;
    if (x.first.edge === x.second.edge && x.first.near[0] === x.second.near[0] && x.first.near[1] === x.second.near[1] && x.first.near[2] === x.second.near[2]) continue;
    seen.add(x.id);
    out.push({ id: x.id, view: x.view, first: copyEdgeRef(x.first), second: copyEdgeRef(x.second) });
  }
  return out;
}
const comPointOk = (ref: unknown): boolean => !!ref && typeof ref === 'object' && !Array.isArray(ref)
  && typeof (ref as DimPoint).bodyKey === 'string' && !!(ref as DimPoint).bodyKey!.trim()
  && isVec3((ref as DimPoint).near);
function readCenterOfMass(raw: unknown): DrawingCenterOfMass[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: DrawingCenterOfMass[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const x = item as Partial<DrawingCenterOfMass>;
    if (typeof x.id !== 'string' || !x.id.trim() || seen.has(x.id)) continue;
    if (!x.view || !SECTION_VIEWS.includes(x.view)) continue;
    if (typeof x.bodyKey !== 'string' || !x.bodyKey.trim()) continue;
    seen.add(x.id);
    const diameter = typeof x.diameter === 'number' && Number.isFinite(x.diameter) && x.diameter >= 2 && x.diameter <= 12
      ? Math.round(x.diameter * 1000) / 1000 : undefined;
    out.push({
      id: x.id,
      view: x.view,
      bodyKey: x.bodyKey,
      ...(x.hidden === true ? { hidden: true as const } : {}),
      ...(diameter !== undefined && Math.abs(diameter - 4) > 1e-6 ? { diameter } : {}),
    });
  }
  return out;
}
function copyDimPoint(p: DimPoint): DimPoint {
  return {
    edge: p.edge,
    at: p.at,
    near: [p.near[0], p.near[1], p.near[2]],
    ...(p.sig !== undefined && sigOk(p.sig) ? { sig: copySig(p.sig) } : {}),
    ...(typeof p.was === 'string' ? { was: p.was } : {}),
    ...(p.ring ? { ring: p.ring.map(copyEdgeRef) } : {}),
    ...(p.second ? { second: copyEdgeRef(p.second) } : {}),
    ...(typeof p.virtualSharpId === 'string' ? { virtualSharpId: p.virtualSharpId } : {}),
    ...(typeof p.bodyKey === 'string' ? { bodyKey: p.bodyKey } : {}),
    ...(typeof p.comId === 'string' ? { comId: p.comId } : {}),
  };
}
function dimPointOk(raw: unknown): raw is DimPoint {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const p = raw as Partial<DimPoint>;
  if (!isVec3(p.near)) return false;
  if (p.sig !== undefined && !sigOk(p.sig)) return false;
  if (p.at === 'com') return typeof p.edge === 'string' && typeof p.bodyKey === 'string' && !!p.bodyKey.trim();
  if (p.at === 'pcd') return typeof p.edge === 'string' && ringOk(p.ring) && (p.ring ?? []).every(m => edgeRefOk(m));
  if (p.at === 'virtual-sharp') {
    const second = p.second;
    return edgeRefOk(p) && edgeRefOk(second);
  }
  if (p.at === 'end' || p.at === 'center') return typeof p.edge === 'string' && !!p.edge;
  return false;
}
function readOrdinateGroups(raw: unknown): DrawingOrdinateGroup[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: DrawingOrdinateGroup[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const x = item as Partial<DrawingOrdinateGroup>;
    if (typeof x.id !== 'string' || !x.id.trim() || seen.has(x.id)) continue;
    if (!x.view || !SECTION_VIEWS.includes(x.view)) continue;
    if (x.axis !== 'horizontal' && x.axis !== 'vertical') continue;
    if (typeof x.lineCoord !== 'number' || !Number.isFinite(x.lineCoord)) continue;
    if (!dimPointOk(x.origin)) continue;
    if (!Array.isArray(x.members)) continue;
    const mSeen = new Set<string>(), members: DrawingOrdinateMember[] = [];
    for (const rawM of x.members) {
      if (!rawM || typeof rawM !== 'object' || Array.isArray(rawM)) continue;
      const m = rawM as Partial<DrawingOrdinateMember>;
      if (typeof m.id !== 'string' || !m.id.trim() || mSeen.has(m.id)) continue;
      if (!dimPointOk(m.point)) continue;
      mSeen.add(m.id);
      const jog = typeof m.jog === 'number' && Number.isFinite(m.jog) && Math.abs(m.jog) >= 0.5 && Math.abs(m.jog) <= 40
        ? Math.round(m.jog * 1000) / 1000 : undefined;
      const tmpl = typeof m.template === 'string' && m.template.trim() && m.template.trim().length <= 80 && !/[\x00-\x1f\x7f]/.test(m.template.trim())
        ? m.template.trim() : undefined;
      members.push({ id: m.id, point: copyDimPoint(m.point), ...(jog !== undefined ? { jog } : {}), ...(tmpl ? { template: tmpl } : {}) });
    }
    seen.add(x.id);
    out.push({ id: x.id, view: x.view, axis: x.axis, origin: copyDimPoint(x.origin), lineCoord: x.lineCoord, ...(x.autoSpace === false ? { autoSpace: false } : {}), members });
  }
  return out;
}
function readBaselineGroups(raw: unknown): DrawingBaselineGroup[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: DrawingBaselineGroup[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const x = item as Partial<DrawingBaselineGroup>;
    if (typeof x.id !== 'string' || !x.id.trim() || seen.has(x.id)) continue;
    if (!x.view || !SECTION_VIEWS.includes(x.view)) continue;
    if (x.axis !== 'horizontal' && x.axis !== 'vertical') continue;
    if (typeof x.lineCoord !== 'number' || !Number.isFinite(x.lineCoord)) continue;
    if (!dimPointOk(x.origin)) continue;
    if (!Array.isArray(x.members)) continue;
    const spacing = typeof x.spacing === 'number' && Number.isFinite(x.spacing) && x.spacing >= 4 && x.spacing <= 40
      ? Math.round(x.spacing * 1000) / 1000 : undefined;
    const mSeen = new Set<string>(), members: DrawingBaselineMember[] = [];
    for (const rawM of x.members) {
      if (!rawM || typeof rawM !== 'object' || Array.isArray(rawM)) continue;
      const m = rawM as Partial<DrawingBaselineMember>;
      if (typeof m.id !== 'string' || !m.id.trim() || mSeen.has(m.id)) continue;
      if (!dimPointOk(m.point)) continue;
      mSeen.add(m.id);
      const tmpl = typeof m.template === 'string' && m.template.trim() && m.template.trim().length <= 80 && !/[\x00-\x1f\x7f]/.test(m.template.trim())
        ? m.template.trim() : undefined;
      members.push({ id: m.id, point: copyDimPoint(m.point), ...(tmpl ? { template: tmpl } : {}) });
    }
    seen.add(x.id);
    out.push({ id: x.id, view: x.view, axis: x.axis, origin: copyDimPoint(x.origin), lineCoord: x.lineCoord, ...(spacing !== undefined ? { spacing } : {}), members });
  }
  return out;
}
function readHoleTables(raw: unknown): DrawingHoleTable[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: DrawingHoleTable[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const x = item as Partial<DrawingHoleTable>;
    if (typeof x.id !== 'string' || !x.id.trim() || seen.has(x.id)) continue;
    if (!x.view || !SECTION_VIEWS.includes(x.view)) continue;
    if (!dimPointOk(x.origin)) continue;
    if (!Array.isArray(x.members) || x.members.length < 1 || x.members.length > 3) continue;
    const mSeen = new Set<string>(), tagSeen = new Set<string>(), ownerSeen = new Set<string>(), members: DrawingHoleTableMember[] = [];
    for (const rawM of x.members) {
      if (!rawM || typeof rawM !== 'object' || Array.isArray(rawM)) continue;
      const m = rawM as Partial<DrawingHoleTableMember>;
      if (typeof m.id !== 'string' || !m.id.trim() || mSeen.has(m.id)) continue;
      if (typeof m.tag !== 'string' || !m.tag.trim() || m.tag.trim().length > 16 || /[\r\n\t]/.test(m.tag)) continue;
      const tag = m.tag.trim();
      if (tagSeen.has(tag.toUpperCase())) continue;
      if (typeof m.owner !== 'string' || !/^n\d+$/.test(m.owner) || ownerSeen.has(m.owner)) continue;
      if (!edgeRefOk(m.rim)) continue;
      mSeen.add(m.id); tagSeen.add(tag.toUpperCase()); ownerSeen.add(m.owner);
      members.push({ id: m.id, tag, owner: m.owner, rim: copyEdgeRef(m.rim) });
    }
    if (!members.length) continue;
    seen.add(x.id);
    out.push({
      id: x.id,
      ...(typeof x.title === 'string' && x.title.trim() && x.title.length <= 120 ? { title: x.title } : {}),
      view: x.view,
      origin: copyDimPoint(x.origin),
      members,
      ...(x.at !== undefined && isXY(x.at) ? { at: [x.at[0], x.at[1]] as XY } : {}),
      ...(x.corner !== undefined && CORNERS.includes(x.corner) ? { corner: x.corner } : {}),
    });
  }
  return out;
}
function readRevisionMarkers(raw: unknown): DrawingRevisionMarker[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: DrawingRevisionMarker[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const x = item as Partial<DrawingRevisionMarker>;
    if (typeof x.id !== 'string' || !x.id.trim() || seen.has(x.id)) continue;
    if (typeof x.revision !== 'string' || !x.revision.trim() || x.revision.length > 6 || /[\r\n\t]/.test(x.revision)) continue;
    if (typeof x.sheet !== 'string' || !/^[A-Za-z0-9_-]{1,16}$/.test(x.sheet)) continue;
    if (!isXY(x.at)) continue;
    seen.add(x.id);
    out.push({
      id: x.id,
      revision: x.revision,
      sheet: x.sheet,
      at: [x.at[0], x.at[1]],
      ...(x.hidden === true ? { hidden: true as const } : {}),
    });
  }
  return out;
}
function readInspectionItems(raw: unknown): DrawingInspectionItem[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>(), seenNums = new Set<number>(), out: DrawingInspectionItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const x = item as Partial<DrawingInspectionItem>;
    if (typeof x.id !== 'string' || !x.id.trim() || seenIds.has(x.id)) continue;
    if (typeof x.number !== 'number' || !Number.isInteger(x.number) || x.number < 1 || x.number > 9999 || seenNums.has(x.number)) continue;
    if (typeof x.dim !== 'string' || !x.dim.trim()) continue;
    if (typeof x.targetKey !== 'string' || !x.targetKey.trim()) continue;
    seenIds.add(x.id);
    seenNums.add(x.number);
    out.push({
      id: x.id,
      number: x.number,
      dim: x.dim,
      targetKey: x.targetKey,
      ...(x.offset !== undefined && isXY(x.offset) ? { offset: [x.offset[0], x.offset[1]] as XY } : {}),
    });
  }
  return out;
}
function readInspectionBaselines(raw: unknown): DrawingInspectionBaseline[] {
  if (!Array.isArray(raw)) return [];
  const seenRev = new Set<string>(), out: DrawingInspectionBaseline[] = [];
  for (const b of raw) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) continue;
    const x = b as Partial<DrawingInspectionBaseline>;
    if (typeof x.revision !== 'string' || !x.revision.trim() || x.revision.length > 6 || /[\r\n\t]/.test(x.revision) || seenRev.has(x.revision)) continue;
    if (!Array.isArray(x.entries)) continue;
    const entries: DrawingInspectionSnapshotEntry[] = [];
    for (const rawE of x.entries) {
      if (!rawE || typeof rawE !== 'object' || Array.isArray(rawE)) continue;
      const e = rawE as Partial<DrawingInspectionSnapshotEntry>;
      if (typeof e.id !== 'string' || !e.id.trim()) continue;
      if (typeof e.number !== 'number' || !Number.isInteger(e.number) || e.number < 1 || e.number > 9999) continue;
      if (typeof e.dim !== 'string' || !e.dim.trim() || typeof e.targetKey !== 'string' || !e.targetKey.trim()) continue;
      entries.push({
        id: e.id,
        number: e.number,
        dim: e.dim,
        targetKey: e.targetKey,
        nominalMm: typeof e.nominalMm === 'number' && Number.isFinite(e.nominalMm) ? e.nominalMm : null,
        text: typeof e.text === 'string' ? e.text : null,
        toleranceSummary: typeof e.toleranceSummary === 'string' ? e.toleranceSummary : null,
      });
    }
    seenRev.add(x.revision);
    out.push({ revision: x.revision, entries });
  }
  return out;
}
function readEdgeConditions(raw: unknown): DrawingEdgeCondition[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: DrawingEdgeCondition[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const x = item as Partial<DrawingEdgeCondition>;
    if (typeof x.id !== 'string' || !x.id.trim() || seen.has(x.id)) continue;
    if (!x.view || !SECTION_VIEWS.includes(x.view)) continue;
    if (!edgeRefOk(x.edge) || !isXY(x.place)) continue;
    if (x.sign !== '+' && x.sign !== '-' && x.sign !== '±' && x.sign !== 'unspecified') continue;
    if (x.direction !== 'any' && x.direction !== 'horizontal' && x.direction !== 'vertical') continue;
    if (x.sign === 'unspecified' && (x.upperMm !== undefined || x.lowerMm !== undefined)) continue;
    if (x.upperMm !== undefined && (typeof x.upperMm !== 'number' || !Number.isFinite(x.upperMm) || x.upperMm <= 0 || x.upperMm > 1000)) continue;
    if (x.lowerMm !== undefined && (x.upperMm === undefined || typeof x.lowerMm !== 'number' || !Number.isFinite(x.lowerMm) || x.lowerMm <= 0 || x.lowerMm > x.upperMm)) continue;
    seen.add(x.id);
    out.push({
      id: x.id,
      view: x.view,
      edge: copyEdgeRef(x.edge),
      place: [x.place[0], x.place[1]],
      sign: x.sign,
      ...(x.upperMm !== undefined ? { upperMm: x.upperMm } : {}),
      ...(x.lowerMm !== undefined ? { lowerMm: x.lowerMm } : {}),
      direction: x.direction,
      ...(x.allAround === true ? { allAround: true as const } : {}),
    });
  }
  return out;
}
const cylinderFaceRefOk = (ref: unknown): ref is CylinderFaceRef => !!ref && typeof ref === 'object' && !Array.isArray(ref) && typeof (ref as CylinderFaceRef).face === 'string' && !!(ref as CylinderFaceRef).face && isVec3((ref as CylinderFaceRef).near);
const isXY = (p: unknown): p is XY => Array.isArray(p) && p.length === 2 && p.every(x => typeof x === 'number' && Number.isFinite(x));
const CORNERS: readonly TableCorner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const cellOk = (c: unknown) => c === null || (typeof c === 'number' && Number.isFinite(c)) || (typeof c === 'string' && c.length <= 120);
const columnOk = (c: unknown) => { const x = c as TableColumn; return !!x && typeof x.key === 'string' && typeof x.label === 'string' && x.label.length <= 120 && (x.unit === undefined || (typeof x.unit === 'string' && x.unit.length <= 20)) && (x.align === undefined || ['start', 'middle', 'end'].includes(x.align)) && (x.digits === undefined || (Number.isInteger(x.digits) && x.digits >= 0 && x.digits <= 6)); };
const stringListOk = (arr: unknown, maxLen = 40): arr is string[] =>
  Array.isArray(arr) && arr.length <= maxLen && arr.every(s => typeof s === 'string' && s.trim().length > 0 && s.length <= 120);
const familyConfigOk = (raw: unknown): raw is FamilyTableConfig => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const f = raw as FamilyTableConfig;
  if (f.parameters !== undefined && !stringListOk(f.parameters, 20)) return false;
  if (f.suppressedFeatures !== undefined && !stringListOk(f.suppressedFeatures, 20)) return false;
  if (f.rowIds !== undefined && !stringListOk(f.rowIds, 200)) return false;
  if (f.includeRowId !== undefined && typeof f.includeRowId !== 'boolean') return false;
  if (f.includePartNumber !== undefined && typeof f.includePartNumber !== 'boolean') return false;
  if (f.includeDescription !== undefined && typeof f.includeDescription !== 'boolean') return false;
  if (f.digits !== undefined && (!Number.isInteger(f.digits) || f.digits < 0 || f.digits > 6)) return false;
  if (f.unit !== undefined && (typeof f.unit !== 'string' || f.unit.length > 20)) return false;
  return true;
};
const csvSourceOk = (raw: unknown): raw is CsvTableSource => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const c = raw as CsvTableSource;
  if (typeof c.content !== 'string' || !c.content.trim() || c.content.length > 200_000) return false;
  if (c.sourceName !== undefined && (typeof c.sourceName !== 'string' || c.sourceName.length > 200)) return false;
  if (c.delimiter !== undefined && c.delimiter !== ',' && c.delimiter !== ';' && c.delimiter !== '\t') return false;
  if (c.hasHeader !== undefined && typeof c.hasHeader !== 'boolean') return false;
  if (c.digits !== undefined && (!Number.isInteger(c.digits) || c.digits < 0 || c.digits > 6)) return false;
  if (c.units !== undefined) {
    if (!c.units || typeof c.units !== 'object' || Array.isArray(c.units)) return false;
    for (const [k, v] of Object.entries(c.units)) {
      if (!k || typeof v !== 'string' || v.length > 20) return false;
    }
  }
  return true;
};
/** A table kept when whole: 1–20 columns and at most 200 rows each as long (given content), or a source's name. */
const isTable = (v: unknown): v is DrawingTable => {
  const x = v as DrawingTable;
  if (!x || typeof x.id !== 'string' || !x.id || (x.title !== undefined && (typeof x.title !== 'string' || x.title.length > 120)) || (x.at !== undefined && !isXY(x.at)) || (x.corner !== undefined && !CORNERS.includes(x.corner)) || (x.whole !== undefined && typeof x.whole !== 'boolean')) return false;
  if (x.from !== undefined) {
    if (typeof x.from !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(x.from) || x.columns !== undefined || x.rows !== undefined) return false;
    if (x.family !== undefined && (x.from !== 'family' || !familyConfigOk(x.family))) return false;
    if (x.csv !== undefined && (x.from !== 'csv' || !csvSourceOk(x.csv))) return false;
    return true;
  }
  return Array.isArray(x.columns) && x.columns.length >= 1 && x.columns.length <= 20 && x.columns.every(columnOk) && Array.isArray(x.rows) && x.rows.length <= 200 && x.rows.every(r => Array.isArray(r) && r.length === x.columns!.length && r.every(cellOk));
};
function readTables(raw: unknown): DrawingTable[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: DrawingTable[] = [];
  for (const v of raw) if (isTable(v) && !seen.has(v.id)) {
    seen.add(v.id);
    out.push(JSON.parse(JSON.stringify({
      id: v.id,
      ...(v.title ? { title: v.title } : {}),
      ...(v.from
        ? {
            from: v.from,
            ...(v.family ? { family: v.family } : {}),
            ...(v.csv ? { csv: v.csv } : {}),
          }
        : { columns: v.columns, rows: v.rows }),
      ...(v.whole ? { whole: true } : {}),
      ...(v.at ? { at: v.at } : {}),
      ...(v.corner ? { corner: v.corner } : {}),
    })) as DrawingTable);
  }
  return out;
}
const isNote = (n: unknown): n is DrawingNote => !!n && typeof (n as DrawingNote).id === 'string' && typeof (n as DrawingNote).text === 'string' && isXY((n as DrawingNote).at);
function readTolerance(t: unknown): Tolerance | null {
  const x = t as Tolerance | undefined, num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  if (x?.kind === 'symmetric' && num(x.value) && x.value > 0) return { kind: 'symmetric', value: x.value };
  if (x?.kind === 'deviation' && num(x.upper) && num(x.lower) && x.upper >= x.lower) return { kind: 'deviation', upper: x.upper, lower: x.lower };
  if (x?.kind === 'fit' && typeof x.code === 'string' && /^[A-Za-z]{1,2}\d{1,2}$/.test(x.code)) return { kind: 'fit', code: x.code };
  return null;
}

/** Transient native identity for one exact solid's Top edges. Never authored or saved with the drawing. */
export interface NativeTopEdge {
  readonly name: string;
  readonly id: string;
  readonly vertices: readonly [string, string];
  readonly ends: readonly [Vec3, Vec3];
}
export type DrawingViews = Record<StandardViewId, BrepProjection> & Partial<Record<'dimetric' | 'trimetric', BrepProjection>> & { faces?: DrawingFace[]; nativeTop?: { readonly edges: readonly NativeTopEdge[] } };
