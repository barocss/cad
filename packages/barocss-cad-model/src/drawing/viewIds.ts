// Pure drawing view/section/detail identifier helpers (zero upward drawing/ dependencies).
import type { DetailRef, DimView, DrawingSection, DrawingSettings, FlatPatternRef, PictorialViewId, SectionRef, SheetViewId, ViewId } from '../doc/drawingTypes';

const FORBIDDEN_VIEW_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const VIEW_IDS: readonly ViewId[] = ['front', 'top', 'right', 'iso'];
export const PICTORIAL_VIEW_IDS: readonly PictorialViewId[] = ['iso', 'dimetric', 'trimetric'];
export const ALL_VIEW_IDS: readonly SheetViewId[] = ['front', 'top', 'right', 'iso', 'dimetric', 'trimetric'];
export const isPictorialView = (v: string): v is PictorialViewId => v === 'iso' || v === 'dimetric' || v === 'trimetric';
export const isSheetViewId = (v: string): v is SheetViewId => (ALL_VIEW_IDS as readonly string[]).includes(v);
export const isSectionRef = (v: string): v is SectionRef => /^section:[A-Z]{1,2}$/.test(v);
export const sectionLetter = (v: SectionRef) => v.slice(8);
export const isDetailRef = (v: string): v is DetailRef => /^detail:[A-Z]{1,2}$/.test(v);
export const detailLetter = (v: DetailRef) => v.slice(7);
export const isFlatPatternRef = (v: string): v is FlatPatternRef => {
  if (!v.startsWith('flat_pattern:')) return false;
  const id = v.slice(13);
  return /^[A-Za-z0-9_-]{1,32}$/.test(id) && !FORBIDDEN_VIEW_KEYS.has(id);
};
export const flatPatternId = (v: FlatPatternRef) => v.slice(13);
/** One of the four core views (not a section's, detail's, or flat pattern's). */
export const isViewId = (v: string): v is ViewId => (VIEW_IDS as readonly string[]).includes(v);
/** The view whose axes a view, a section or a detail is drawn in (a section's view; a detail's parent's); unknown: the front. */
export function baseViewOf(v: DimView, sections: readonly { id: string; view: ViewId }[], details: readonly { id: string; view: DimView }[] = []): ViewId {
  if (isFlatPatternRef(v)) return 'front';
  if (isDetailRef(v)) { const d = details.find(x => x.id === detailLetter(v)); return d && !isDetailRef(d.view) ? baseViewOf(d.view, sections) : 'front'; }
  if (isSectionRef(v)) return sections.find(x => x.id === sectionLetter(v))?.view ?? 'front';
  return v;
}
/** A dimension's view read from a file: a view, a section's letter, a detail's, or a flat pattern's. */
export const isDimView = (v: unknown): v is DimView => typeof v === 'string' && (isViewId(v) || isSectionRef(v) || isDetailRef(v) || isFlatPatternRef(v));

/** The drawing's sections: its list, or the one `section` older files have (A on the front view). */
export const sectionsOf = (s: Pick<DrawingSettings, 'section' | 'sections'>): DrawingSection[] => s.sections ?? (s.section ? [{ id: 'A', view: 'front', at: s.section.y }] : []);
/** The settings with these sections: one A on the front as `section` (as files have always had it), more as `sections`. */
export function withSections(s: DrawingSettings, list: readonly DrawingSection[]): DrawingSettings {
  const rest = { ...s }; delete rest.section; delete rest.sections;
  if (!list.length) return rest;
  if (list.length === 1 && list[0].id === 'A' && list[0].view === 'front' && !list[0].dir && !list[0].half && !list[0].steps && !list[0].removed && !list[0].revolved && !list[0].hideHatch) return { ...rest, section: { y: list[0].at } };
  return { ...rest, sections: list.map(x => ({ ...x })) };
}
/** The next free section letter (A, B, … Z; then AA, AB, …); `also`: letters taken otherwise (DR-1: the details'). */
export function nextSectionId(list: readonly DrawingSection[], also: Iterable<string> = []): string {
  const used = new Set([...list.map(x => x.id), ...also]);
  for (let k = 0; ; k++) { const id = k < 26 ? String.fromCharCode(65 + k) : String.fromCharCode(64 + Math.floor(k / 26)) + String.fromCharCode(65 + k % 26); if (!used.has(id)) return id; }
}
/** Detail letters owned by dimensions or standalone frames, including unresolved ones from a saved drawing. */
export function annotatedDetailLetters(s: Pick<DrawingSettings, 'dimensions' | 'frames'>): Set<string> {
  const views = [...s.dimensions.map(d => d.view), ...(s.frames ?? []).map(f => f.view)];
  return new Set(views.filter(v => v !== undefined && isDetailRef(v)).map(detailLetter));
}
/** An absent detail's annotation or sheet assignment still reserves its letter. */
export function reservedDetailLetters(s: Pick<DrawingSettings, 'dimensions' | 'frames' | 'sheets'>): Set<string> {
  const letters = annotatedDetailLetters(s);
  for (const sheet of s.sheets ?? []) for (const view of sheet.views) if (isDetailRef(view)) letters.add(detailLetter(view));
  return letters;
}
/** Retained references reserve an absent section's identity; creating a new cut is not a repair. */
export function reservedSectionLetters(s: Pick<DrawingSettings, 'dimensions' | 'frames' | 'details' | 'sheets'>): Set<string> {
  const views = [...s.dimensions.map(d => d.view), ...(s.frames ?? []).map(f => f.view), ...(s.details ?? []).map(d => d.view), ...(s.sheets ?? []).flatMap(sheet => sheet.views)];
  return new Set(views.filter((v): v is SectionRef => v !== undefined && isSectionRef(v)).map(sectionLetter));
}
