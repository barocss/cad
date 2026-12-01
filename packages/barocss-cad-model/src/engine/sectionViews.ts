// Persisted named section analysis views: display-only section planes, mode, hatch, and active toggle state.
// Validation fails closed without coercion or defaults; stored views never alter geometry, history, assembly steps,
// or export authority and are stripped by evaluatedPart().
import type { Axis, SectionView, SectionViewMode, SectionViewPlane, StudioDoc } from '../doc/types';
import { problem, refused, type Problem } from './refusal';

export const MAX_SECTION_VIEWS = 32;
export const MAX_SECTION_VIEW_PLANES = 6;
export const MAX_SECTION_NAME_LENGTH = 80;
export const MAX_SECTION_ID_LENGTH = 80;
export const MAX_SECTION_FACE_LENGTH = 120;

const VIEW_FIELDS = new Set(['id', 'name', 'mode', 'planes', 'active', 'showHatch']);
const PLANE_FIELDS = new Set(['normal', 'offset', 'axis', 'face']);
const SECTION_MODES = new Set<SectionViewMode>(['plane', 'box', 'planes', 'cutout']);
const AXES = new Set<Axis>(['x', 'y', 'z']);

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const cleanZero = (value: number): number => (value === 0 ? 0 : value);

function checkSectionPlane(value: unknown, where: string): Problem[] {
  const bad = (reason: string) => [problem('SECTION_VIEW_INPUT', `${where}: ${reason}`)];
  if (!record(value)) return bad('plane must be an object');
  const extra = Object.keys(value).find(key => !PLANE_FIELDS.has(key));
  if (extra !== undefined) return bad(`unknown plane field ${extra}`);
  if (!Array.isArray(value.normal) || value.normal.length !== 3
    || !finite(value.normal[0]) || !finite(value.normal[1]) || !finite(value.normal[2])) {
    return bad('plane.normal must be [nx, ny, nz] of three finite numbers');
  }
  const [nx, ny, nz] = value.normal;
  const normLen = Math.hypot(nx, ny, nz);
  if (!(normLen > 1e-12) || !Number.isFinite(normLen)) {
    return bad('plane.normal must have positive finite length');
  }
  if (!finite(value.offset) || !Number.isFinite(value.offset / normLen)) {
    return bad('plane.offset must be a finite number');
  }
  if (value.axis !== undefined && (typeof value.axis !== 'string' || !AXES.has(value.axis as Axis))) {
    return bad('plane.axis must be x, y, or z when specified');
  }
  if (value.face !== undefined) {
    if (typeof value.face !== 'string' || !value.face.trim() || value.face !== value.face.trim() || value.face.length > MAX_SECTION_FACE_LENGTH) {
      return bad(`plane.face must be a trimmed non-empty string up to ${MAX_SECTION_FACE_LENGTH} characters`);
    }
  }
  return [];
}

/** Validate persisted named section analysis views: empty when valid or absent, or the first problem. */
export function checkSectionViews(value: unknown, where = 'sectionViews'): Problem[] {
  if (value === undefined) return [];
  const bad = (reason: string) => [problem('SECTION_VIEW_INPUT', `${where}: ${reason}`)];
  if (!Array.isArray(value)) return bad('expected an array of named section views');
  if (value.length > MAX_SECTION_VIEWS) return bad(`at most ${MAX_SECTION_VIEWS} named section views are supported`);
  const ids = new Set<string>();
  for (let index = 0; index < value.length; index++) {
    const item = value[index];
    const at = `${where}[${index}]`;
    const itemBad = (reason: string) => [problem('SECTION_VIEW_INPUT', `${at}: ${reason}`)];
    if (!record(item)) return itemBad('expected a section view object');
    const extra = Object.keys(item).find(key => !VIEW_FIELDS.has(key));
    if (extra !== undefined) return itemBad(`unknown field ${extra}`);
    if (typeof item.id !== 'string' || !item.id.trim() || item.id !== item.id.trim() || item.id.length > MAX_SECTION_ID_LENGTH) {
      return itemBad(`id must be a trimmed non-empty string up to ${MAX_SECTION_ID_LENGTH} characters`);
    }
    if (ids.has(item.id)) return itemBad(`duplicate section view id "${item.id}"`);
    ids.add(item.id);
    if (typeof item.name !== 'string' || !item.name.trim() || item.name !== item.name.trim() || item.name.length > MAX_SECTION_NAME_LENGTH) {
      return itemBad(`name must be a trimmed non-empty string up to ${MAX_SECTION_NAME_LENGTH} characters`);
    }
    if (typeof item.mode !== 'string' || !SECTION_MODES.has(item.mode as SectionViewMode)) {
      return itemBad('mode must be plane, box, planes, or cutout');
    }
    if (!Array.isArray(item.planes) || item.planes.length === 0 || item.planes.length > MAX_SECTION_VIEW_PLANES) {
      return itemBad(`planes must contain between 1 and ${MAX_SECTION_VIEW_PLANES} planes`);
    }
    for (let pIdx = 0; pIdx < item.planes.length; pIdx++) {
      const planeProblems = checkSectionPlane(item.planes[pIdx], `${at}.planes[${pIdx}]`);
      if (planeProblems.length) return planeProblems;
    }
    if (item.active !== undefined && typeof item.active !== 'boolean') {
      return itemBad('active must be a boolean when specified');
    }
    if (item.showHatch !== undefined && typeof item.showHatch !== 'boolean') {
      return itemBad('showHatch must be a boolean when specified');
    }
  }
  return [];
}

/** Validate section views across the document tree, including placed instances and pending revisions. */
export function checkDocumentSectionViews(doc: unknown, where = '', seen = new Set<object>()): Problem[] {
  if (!record(doc) || seen.has(doc)) return [];
  seen.add(doc);
  const own = checkSectionViews(doc.sectionViews, `${where}sectionViews`);
  if (own.length) return own;
  for (const [index, instance] of (Array.isArray(doc.instances) ? doc.instances : []).entries()) {
    if (!record(instance)) continue;
    const problems = checkDocumentSectionViews(instance.doc, `${where}instances[${index}].doc.`, seen);
    if (problems.length) return problems;
  }
  if (record(doc.pendingParts)) {
    for (const [id, pending] of Object.entries(doc.pendingParts)) {
      if (!record(pending)) continue;
      const problems = checkDocumentSectionViews(pending.doc, `${where}pendingParts[${JSON.stringify(id)}].doc.`, seen);
      if (problems.length) return problems;
    }
  }
  return [];
}

function copyPlane(plane: SectionViewPlane): SectionViewPlane {
  return {
    normal: [cleanZero(plane.normal[0]), cleanZero(plane.normal[1]), cleanZero(plane.normal[2])],
    offset: cleanZero(plane.offset),
    ...(plane.axis !== undefined ? { axis: plane.axis } : {}),
    ...(plane.face !== undefined ? { face: plane.face } : {}),
  };
}

/** Return an immutable copy of `doc` with validated section views (omitting the field when empty). */
export function withSectionViews(doc: StudioDoc, views: readonly SectionView[]): StudioDoc {
  const [problemFound] = checkSectionViews(views);
  if (problemFound) throw refused(problemFound);
  const copied: SectionView[] = views.map(view => ({
    id: view.id,
    name: view.name,
    mode: view.mode,
    planes: view.planes.map(copyPlane),
    ...(view.active !== undefined ? { active: view.active } : {}),
    ...(view.showHatch !== undefined ? { showHatch: view.showHatch } : {}),
  }));
  const next: StudioDoc = { ...doc };
  if (copied.length === 0) delete next.sectionViews;
  else next.sectionViews = copied;
  return next;
}

/** Allocate the next unique named section view ID (`section-1`, `section-2`, ...). */
export function allocateSectionViewId(views: readonly SectionView[]): string {
  const used = new Set(views.map(v => v.id));
  for (let n = 1; n <= MAX_SECTION_VIEWS + 1; n++) {
    const candidate = `section-${n}`;
    if (!used.has(candidate)) return candidate;
  }
  return `section-${Date.now()}`;
}
