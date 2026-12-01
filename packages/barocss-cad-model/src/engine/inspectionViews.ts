// Persisted named inspection views: display-only camera + stable body visibility subsets.
// Validation fails closed without coercion or defaults; missing/hidden body references remain stored and are
// diagnosed at display time without altering geometry, history, Render camera, assembly steps, or export authority.
import type { InspectionView, StudioDoc } from '../doc/types';
import { problem, refused, type Problem } from './refusal';

export const MAX_INSPECTION_VIEWS = 2;
export const MAX_INSPECTION_NAME_LENGTH = 80;
export const MAX_INSPECTION_ID_LENGTH = 80;

const VIEW_FIELDS = new Set(['id', 'name', 'camera', 'visibleKeys']);
const CAMERA_FIELDS = new Set(['target', 'distance', 'yaw', 'pitch', 'fovY', 'ortho']);

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const cleanZero = (value: number): number => (value === 0 ? 0 : value);

function checkInspectionCamera(value: unknown, where: string): Problem[] {
  const bad = (reason: string) => [problem('INSPECTION_VIEW_INPUT', `${where}: ${reason}`)];
  if (!record(value)) return bad('camera must be an object');
  const extra = Object.keys(value).find(key => !CAMERA_FIELDS.has(key));
  if (extra !== undefined) return bad(`unknown camera field ${extra}`);
  if (!Array.isArray(value.target) || value.target.length !== 3
    || !finite(value.target[0]) || !finite(value.target[1]) || !finite(value.target[2])) {
    return bad('camera.target must be [x, y, z] of three finite numbers');
  }
  if (!finite(value.distance) || value.distance <= 0) return bad('camera.distance must be a finite number greater than 0');
  if (!finite(value.yaw)) return bad('camera.yaw must be a finite number');
  if (!finite(value.pitch)) return bad('camera.pitch must be a finite number');
  if (!finite(value.fovY) || value.fovY <= 0 || value.fovY >= Math.PI) return bad('camera.fovY must be a finite number between 0 and PI');
  if (typeof value.ortho !== 'boolean') return bad('camera.ortho must be a boolean');
  return [];
}

/** Validate persisted named inspection views: empty when valid or absent, or the first problem. */
export function checkInspectionViews(value: unknown, where = 'inspectionViews'): Problem[] {
  if (value === undefined) return [];
  const bad = (reason: string) => [problem('INSPECTION_VIEW_INPUT', `${where}: ${reason}`)];
  if (!Array.isArray(value)) return bad('expected an array of named inspection views');
  if (value.length > MAX_INSPECTION_VIEWS) return bad(`at most ${MAX_INSPECTION_VIEWS} named inspection views are supported`);
  const ids = new Set<string>();
  for (let index = 0; index < value.length; index++) {
    const item = value[index];
    const at = `${where}[${index}]`;
    const itemBad = (reason: string) => [problem('INSPECTION_VIEW_INPUT', `${at}: ${reason}`)];
    if (!record(item)) return itemBad('expected an inspection view object');
    const extra = Object.keys(item).find(key => !VIEW_FIELDS.has(key));
    if (extra !== undefined) return itemBad(`unknown field ${extra}`);
    if (typeof item.id !== 'string' || !item.id.trim() || item.id !== item.id.trim() || item.id.length > MAX_INSPECTION_ID_LENGTH) {
      return itemBad(`id must be a trimmed non-empty string up to ${MAX_INSPECTION_ID_LENGTH} characters`);
    }
    if (ids.has(item.id)) return itemBad(`duplicate inspection view id "${item.id}"`);
    ids.add(item.id);
    if (typeof item.name !== 'string' || !item.name.trim() || item.name !== item.name.trim() || item.name.length > MAX_INSPECTION_NAME_LENGTH) {
      return itemBad(`name must be a trimmed non-empty string up to ${MAX_INSPECTION_NAME_LENGTH} characters`);
    }
    const cameraProblems = checkInspectionCamera(item.camera, `${at}.camera`);
    if (cameraProblems.length) return cameraProblems;
    if (!Array.isArray(item.visibleKeys) || item.visibleKeys.length === 0) {
      return itemBad('visibleKeys must be a non-empty array of stable body keys');
    }
    const keys = new Set<string>();
    for (const key of item.visibleKeys) {
      if (typeof key !== 'string' || !key.trim() || key !== key.trim()) {
        return itemBad('visibleKeys entries must be trimmed non-empty stable body keys');
      }
      if (keys.has(key)) return itemBad(`duplicate visible body key "${key}"`);
      keys.add(key);
    }
  }
  return [];
}

/** Validate inspection views across the document tree, including placed instances and pending revisions. */
export function checkDocumentInspectionViews(doc: unknown, where = '', seen = new Set<object>()): Problem[] {
  if (!record(doc) || seen.has(doc)) return [];
  seen.add(doc);
  const own = checkInspectionViews(doc.inspectionViews, `${where}inspectionViews`);
  if (own.length) return own;
  for (const [index, instance] of (Array.isArray(doc.instances) ? doc.instances : []).entries()) {
    if (!record(instance)) continue;
    const problems = checkDocumentInspectionViews(instance.doc, `${where}instances[${index}].doc.`, seen);
    if (problems.length) return problems;
  }
  if (record(doc.pendingParts)) {
    for (const [id, pending] of Object.entries(doc.pendingParts)) {
      if (!record(pending)) continue;
      const problems = checkDocumentInspectionViews(pending.doc, `${where}pendingParts[${JSON.stringify(id)}].doc.`, seen);
      if (problems.length) return problems;
    }
  }
  return [];
}

/** Return an immutable copy of `doc` with validated inspection views (omitting the field when empty). */
export function withInspectionViews(doc: StudioDoc, views: readonly InspectionView[]): StudioDoc {
  const [problemFound] = checkInspectionViews(views);
  if (problemFound) throw refused(problemFound);
  const copied: InspectionView[] = views.map(view => ({
    id: view.id,
    name: view.name,
    camera: {
      target: [cleanZero(view.camera.target[0]), cleanZero(view.camera.target[1]), cleanZero(view.camera.target[2])],
      distance: cleanZero(view.camera.distance),
      yaw: cleanZero(view.camera.yaw),
      pitch: cleanZero(view.camera.pitch),
      fovY: cleanZero(view.camera.fovY),
      ortho: view.camera.ortho,
    },
    visibleKeys: [...view.visibleKeys],
  }));
  const next: StudioDoc = { ...doc };
  if (copied.length === 0) delete next.inspectionViews;
  else next.inspectionViews = copied;
  return next;
}
