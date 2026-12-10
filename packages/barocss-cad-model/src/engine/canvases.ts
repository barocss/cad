// Persisted parametric Reference Canvases (image decals / caliper photos / blueprints) with 2-point calibration math.
// Display-only reference layer stored cleanly in StudioDoc.canvases + binary u8 blobs; stripped by evaluatedPart().
import { featureId } from '../doc/ids';
import { featureLabel } from '../doc/labels';
import { isConstructionPlaneNode, type CanvasMimeType, type CanvasPlaneKind, type DocCanvas, type DocPlane, type ModelNode, type StudioDoc } from '../doc/types';
import { problem, type Problem } from './refusal';
import type { Vec3 as V3 } from '../doc/refTypes';
import { dot as dot3, sub as sub3 } from './vec3';
import { isObj as isRecord, isFiniteNum } from '../util/guards';

export const MAX_CANVASES = 32;
export const MAX_CANVAS_ID_LENGTH = 80;
export const MAX_CANVAS_NAME_LENGTH = 120;
export const MAX_CANVAS_PIXEL_DIM = 16384;
export const DEFAULT_CANVAS_EXTENT_MM = 100;

const SHA256_RE = /^[0-9a-f]{64}$/;
const MIME_TYPES = new Set<CanvasMimeType>(['image/png', 'image/jpeg', 'image/svg+xml']);
const PLANE_KINDS = new Set<CanvasPlaneKind>(['xy', 'xz', 'yz', 'construction', 'face']);
const CANVAS_FIELDS = new Set([
  'id', 'name', 'blob', 'mimeType', 'widthPx', 'heightPx',
  'plane', 'planeRef', 'planeKind',
  'offsetX', 'offsetY', 'rotationDeg', 'scale',
  'flipX', 'flipY', 'opacity', 'hidden',
]);
const PLANE_FIELDS = new Set(['origin', 'normal', 'xAxis']);
const PLANE_VECTOR_KEYS = ['origin', 'normal', 'xAxis'] as const;
const CANVAS_BOOL_FLAGS = ['flipX', 'flipY', 'hidden'] as const;
const EMPTY_CANVASES: readonly DocCanvas[] = [];
const SEED_X: readonly [number, number, number] = [1, 0, 0];
const SEED_Y: readonly [number, number, number] = [0, 1, 0];
const ERR_TARGET_DISTANCE = { error: 'Enter a positive finite target distance between 0.0001 mm and 1,000,000 mm.' };
const ERR_DISTINCT_POINTS = { error: 'Pick two distinct points on the reference canvas before calibrating.' };
const ERR_INVALID_SCALE = { error: 'Calibration produced an invalid scale factor.' };

type V2 = [number, number];

const cleanZero = (v: number): number => (Object.is(v, -0) ? 0 : v);
const cross3 = (a: readonly [number, number, number], b: readonly [number, number, number]): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm3 = (v: readonly [number, number, number]): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [cleanZero(v[0] / l), cleanZero(v[1] / l), cleanZero(v[2] / l)] : [0, 0, 1];
};

export function isCanvasMimeType(value: unknown): value is CanvasMimeType {
  return typeof value === 'string' && MIME_TYPES.has(value as CanvasMimeType);
}

/** Resolve PNG/JPEG/SVG MIME type from filename extension or browser `File.type`. */
export function canvasMimeFromFile(filename: string, declaredType?: string): CanvasMimeType | null {
  const mime = declaredType?.trim().toLowerCase() ?? '';
  if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/jpg') {
    return mime === 'image/jpg' ? 'image/jpeg' : mime;
  }
  if (mime === 'image/svg+xml' || mime === 'image/svg') return 'image/svg+xml';
  const ext = filename.trim().toLowerCase().split('.').pop();
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'svg') return 'image/svg+xml';
  return null;
}

export function allocateCanvasId(canvases: readonly DocCanvas[] = EMPTY_CANVASES): string {
  const used = new Set(canvases.map(c => c.id));
  let index = canvases.length + 1;
  while (used.has(`canvas-${index}`)) index++;
  return `canvas-${index}`;
}

/** Clean orthonormal world frame `{ origin, xAxis, yAxis, normal }` for a canvas plane. */
export function canvasPlaneAxes(plane: DocPlane): { origin: V3; xAxis: V3; yAxis: V3; normal: V3 } {
  const n = norm3(plane.normal);
  const rawX = sub3(plane.xAxis, [n[0] * dot3(plane.xAxis, n), n[1] * dot3(plane.xAxis, n), n[2] * dot3(plane.xAxis, n)]);
  let x = rawX;
  if (Math.hypot(x[0], x[1], x[2]) < 1e-9) {
    const seed = Math.abs(n[0]) < 0.9 ? SEED_X : SEED_Y;
    x = cross3(n, seed);
  }
  const xAxis = norm3(x);
  const yAxis = norm3(cross3(n, xAxis));
  return {
    origin: [cleanZero(plane.origin[0]), cleanZero(plane.origin[1]), cleanZero(plane.origin[2])],
    xAxis,
    yAxis,
    normal: n,
  };
}

/** Convert plane coordinates `[u, v]` (mm) to 3D world coordinates `[x, y, z]` (mm). */
export function canvasPlaneToWorld(plane: DocPlane, uv: readonly [number, number]): V3 {
  const axes = canvasPlaneAxes(plane);
  return [
    cleanZero(axes.origin[0] + axes.xAxis[0] * uv[0] + axes.yAxis[0] * uv[1]),
    cleanZero(axes.origin[1] + axes.xAxis[1] * uv[0] + axes.yAxis[1] * uv[1]),
    cleanZero(axes.origin[2] + axes.xAxis[2] * uv[0] + axes.yAxis[2] * uv[1]),
  ];
}

/** Project a 3D world point onto a canvas plane `[u, v]` (mm). */
export function worldToCanvasPlane(plane: DocPlane, world: readonly [number, number, number]): V2 {
  const axes = canvasPlaneAxes(plane);
  const d = sub3(world, axes.origin);
  return [cleanZero(dot3(d, axes.xAxis)), cleanZero(dot3(d, axes.yAxis))];
}

/** Intersect a 3D ray with a canvas plane and return `[u, v]` (mm) in plane coordinates, or `null`. */
export function canvasRayOnPlane(plane: DocPlane, rayOrigin: readonly [number, number, number], rayDir: readonly [number, number, number]): V2 | null {
  const axes = canvasPlaneAxes(plane);
  const denom = dot3(rayDir, axes.normal);
  if (Math.abs(denom) < 1e-9) return null;
  const t = dot3(sub3(axes.origin, rayOrigin), axes.normal) / denom;
  if (!Number.isFinite(t) || t < 0) return null;
  return worldToCanvasPlane(plane, [
    rayOrigin[0] + rayDir[0] * t,
    rayOrigin[1] + rayDir[1] * t,
    rayOrigin[2] + rayDir[2] * t,
  ]);
}

export type CanvasTransformFields = Pick<DocCanvas, 'widthPx' | 'heightPx' | 'offsetX' | 'offsetY' | 'rotationDeg' | 'scale' | 'flipX' | 'flipY'>;

/** Convert image pixel coordinates `(px, py)` (top-left `(0, 0)`, bottom-right `(W, H)`) to plane coordinates `[u, v]` (mm). */
export function canvasPixelToPlane(canvas: CanvasTransformFields, px: number, py: number): V2 {
  const cx = px - canvas.widthPx * 0.5;
  const cy = canvas.heightPx * 0.5 - py;
  const sx = canvas.flipX ? -cx : cx;
  const sy = canvas.flipY ? -cy : cy;
  const lx = sx * canvas.scale;
  const ly = sy * canvas.scale;
  const rad = (canvas.rotationDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    cleanZero(canvas.offsetX + lx * c - ly * s),
    cleanZero(canvas.offsetY + lx * s + ly * c),
  ];
}

/** Convert plane coordinates `[u, v]` (mm) back into image pixel coordinates `(px, py)`. */
export function planeToCanvasPixel(canvas: CanvasTransformFields, uv: readonly [number, number]): V2 {
  const dx = uv[0] - canvas.offsetX;
  const dy = uv[1] - canvas.offsetY;
  const rad = (canvas.rotationDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const lx = dx * c + dy * s;
  const ly = -dx * s + dy * c;
  const sx = lx / canvas.scale;
  const sy = ly / canvas.scale;
  const cx = canvas.flipX ? -sx : sx;
  const cy = canvas.flipY ? -sy : sy;
  return [
    cleanZero(cx + canvas.widthPx * 0.5),
    cleanZero(canvas.heightPx * 0.5 - cy),
  ];
}

/** Check whether a plane-space `[u, v]` point lies inside the canvas image quad (with optional tolerance in pixels). */
export function isPlanePointOnCanvas(canvas: CanvasTransformFields, uv: readonly [number, number], padPx = 0): boolean {
  const [px, py] = planeToCanvasPixel(canvas, uv);
  return px >= -padPx && px <= canvas.widthPx + padPx && py >= -padPx && py <= canvas.heightPx + padPx;
}

/** Compute world-space corners `[topLeft, topRight, bottomRight, bottomLeft]` and physical mm extents of a canvas. */
export function canvasWorldQuad(canvas: DocCanvas, resolvedPlane: DocPlane = canvas.plane): {
  topLeft: V3;
  topRight: V3;
  bottomRight: V3;
  bottomLeft: V3;
  center: V3;
  normal: V3;
  widthMm: number;
  heightMm: number;
} {
  const axes = canvasPlaneAxes(resolvedPlane);
  const w = canvas.widthPx;
  const h = canvas.heightPx;
  return {
    topLeft: canvasPlaneToWorld(resolvedPlane, canvasPixelToPlane(canvas, 0, 0)),
    topRight: canvasPlaneToWorld(resolvedPlane, canvasPixelToPlane(canvas, w, 0)),
    bottomRight: canvasPlaneToWorld(resolvedPlane, canvasPixelToPlane(canvas, w, h)),
    bottomLeft: canvasPlaneToWorld(resolvedPlane, canvasPixelToPlane(canvas, 0, h)),
    center: canvasPlaneToWorld(resolvedPlane, [canvas.offsetX, canvas.offsetY]),
    normal: axes.normal,
    widthMm: w * canvas.scale,
    heightMm: h * canvas.scale,
  };
}

export interface CreateDocCanvasInput {
  id?: string;
  name: string;
  blob: string;
  mimeType: CanvasMimeType;
  widthPx: number;
  heightPx: number;
  plane: DocPlane;
  planeRef?: number;
  planeKind?: CanvasPlaneKind;
  offsetX?: number;
  offsetY?: number;
  rotationDeg?: number;
  scale?: number;
  targetMaxExtentMm?: number;
  flipX?: boolean;
  flipY?: boolean;
  opacity?: number;
  hidden?: boolean;
}

/** Construct a validated `DocCanvas` entry with clean numeric values. */
export function createDocCanvas(input: CreateDocCanvasInput, existing: readonly DocCanvas[] = EMPTY_CANVASES): DocCanvas {
  const widthPx = Math.max(1, Math.round(input.widthPx));
  const heightPx = Math.max(1, Math.round(input.heightPx));
  const maxDim = Math.max(widthPx, heightPx);
  const extentMm = isFiniteNum(input.targetMaxExtentMm) && input.targetMaxExtentMm > 0
    ? input.targetMaxExtentMm
    : DEFAULT_CANVAS_EXTENT_MM;
  const scale = isFiniteNum(input.scale) && input.scale > 0 ? input.scale : extentMm / maxDim;
  const opacity = isFiniteNum(input.opacity) ? Math.max(0, Math.min(1, input.opacity)) : 0.75;
  const axes = canvasPlaneAxes(input.plane);
  const trimmedName = input.name.trim() || 'Reference Canvas';
  const name = trimmedName.slice(0, MAX_CANVAS_NAME_LENGTH);
  const id = (input.id?.trim() || allocateCanvasId(existing)).slice(0, MAX_CANVAS_ID_LENGTH);
  return {
    id,
    name,
    blob: input.blob,
    mimeType: input.mimeType,
    widthPx,
    heightPx,
    plane: {
      origin: axes.origin,
      normal: axes.normal,
      xAxis: axes.xAxis,
    },
    ...(input.planeRef !== undefined ? { planeRef: input.planeRef } : {}),
    ...(input.planeKind ? { planeKind: input.planeKind } : {}),
    offsetX: cleanZero(isFiniteNum(input.offsetX) ? input.offsetX : 0),
    offsetY: cleanZero(isFiniteNum(input.offsetY) ? input.offsetY : 0),
    rotationDeg: cleanZero(isFiniteNum(input.rotationDeg) ? input.rotationDeg : 0),
    scale,
    ...(input.flipX ? { flipX: true } : {}),
    ...(input.flipY ? { flipY: true } : {}),
    opacity,
    ...(input.hidden ? { hidden: true } : {}),
  };
}

/** Immutable append or replace-by-id of a `DocCanvas` in `doc.canvases`. */
export function withCanvas(doc: StudioDoc, canvas: DocCanvas): StudioDoc {
  const current = doc.canvases ?? EMPTY_CANVASES;
  const exists = current.some(c => c.id === canvas.id);
  const canvases = exists ? current.map(c => (c.id === canvas.id ? canvas : c)) : [...current, canvas];
  return { ...doc, canvases };
}

export type CanvasPatch = Partial<Pick<
  DocCanvas,
  'name' | 'plane' | 'planeRef' | 'planeKind' | 'offsetX' | 'offsetY' | 'rotationDeg' | 'scale' | 'flipX' | 'flipY' | 'opacity' | 'hidden'
>>;

/** Immutably patch one canvas in `doc.canvases`. Returns `doc` unchanged if `id` is missing. */
export function updateCanvas(doc: StudioDoc, id: string, patch: CanvasPatch): StudioDoc {
  const current = doc.canvases;
  if (!current?.length) return doc;
  const idx = current.findIndex(c => c.id === id);
  if (idx < 0) return doc;
  const prev = current[idx];
  const nextItem: DocCanvas = {
    ...prev,
    ...(patch.name !== undefined ? { name: patch.name.trim().slice(0, MAX_CANVAS_NAME_LENGTH) || prev.name } : {}),
    ...(patch.plane !== undefined ? { plane: patch.plane } : {}),
    ...(Object.prototype.hasOwnProperty.call(patch, 'planeRef')
      ? (patch.planeRef !== undefined ? { planeRef: patch.planeRef } : {})
      : (prev.planeRef !== undefined ? { planeRef: prev.planeRef } : {})),
    ...(Object.prototype.hasOwnProperty.call(patch, 'planeKind')
      ? (patch.planeKind !== undefined ? { planeKind: patch.planeKind } : {})
      : (prev.planeKind !== undefined ? { planeKind: prev.planeKind } : {})),
    ...(patch.offsetX !== undefined && isFiniteNum(patch.offsetX) ? { offsetX: cleanZero(patch.offsetX) } : {}),
    ...(patch.offsetY !== undefined && isFiniteNum(patch.offsetY) ? { offsetY: cleanZero(patch.offsetY) } : {}),
    ...(patch.rotationDeg !== undefined && isFiniteNum(patch.rotationDeg) ? { rotationDeg: cleanZero(patch.rotationDeg) } : {}),
    ...(patch.scale !== undefined && isFiniteNum(patch.scale) && patch.scale > 0 ? { scale: patch.scale } : {}),
    ...(patch.flipX !== undefined ? { flipX: patch.flipX } : {}),
    ...(patch.flipY !== undefined ? { flipY: patch.flipY } : {}),
    ...(patch.opacity !== undefined && isFiniteNum(patch.opacity) ? { opacity: Math.max(0, Math.min(1, patch.opacity)) } : {}),
    ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
  };
  if (patch.planeRef === undefined && Object.prototype.hasOwnProperty.call(patch, 'planeRef')) delete nextItem.planeRef;
  if (!nextItem.flipX) delete nextItem.flipX;
  if (!nextItem.flipY) delete nextItem.flipY;
  if (!nextItem.hidden) delete nextItem.hidden;
  const canvases = current.map((item, k) => (k === idx ? nextItem : item));
  return { ...doc, canvases };
}

/** Toggle visibility (`hidden`) for a single canvas. */
export function setCanvasHidden(doc: StudioDoc, id: string, hidden: boolean): StudioDoc {
  return updateCanvas(doc, id, { hidden });
}

/** Remove one canvas by id (omits `canvases` field when empty so `doc` stays minimal). */
export function removeCanvas(doc: StudioDoc, id: string): StudioDoc {
  const current = doc.canvases;
  if (!current?.length) return doc;
  const canvases = current.filter(c => c.id !== id);
  if (canvases.length === current.length) return doc;
  const next = { ...doc };
  if (canvases.length === 0) delete next.canvases;
  else next.canvases = canvases;
  return next;
}

export interface CanvasPlaneRefErrorEntry {
  canvasId: string;
  canvasName: string;
  planeRef: number;
  planeLabel?: string;
}

export interface RemapCanvasPlaneRefsOptions {
  /** Baseline node list before the edit, used to verify plane node identity and format labels. */
  beforeNodes?: readonly ModelNode[];
  /** Post-edit node list. */
  afterNodes: readonly ModelNode[];
  /** Map from baseline node index to post-edit node index (`undefined` or negative means removed). */
  mapIndex: (oldIndex: number) => number | undefined;
  /** Optional explicit set of removed baseline node indices. */
  removed?: ReadonlySet<number>;
}

export type RemapCanvasPlaneRefsResult =
  | { canvases: DocCanvas[] | undefined; changed: boolean }
  | { error: string; problematicCanvases: CanvasPlaneRefErrorEntry[] };

function normalizedDocPlane(plane: DocPlane): DocPlane {
  const axes = canvasPlaneAxes(plane);
  return { origin: axes.origin, normal: axes.normal, xAxis: axes.xAxis };
}

function formatPlaneRefTarget(entry: CanvasPlaneRefErrorEntry): string {
  return entry.planeLabel
    ? `${entry.planeLabel} (feature ${entry.planeRef + 1})`
    : `construction plane node ${entry.planeRef}`;
}

function formatAttachedCanvasPlaneError(entries: readonly CanvasPlaneRefErrorEntry[]): string {
  if (entries.length === 1) {
    const entry = entries[0];
    return `Reference Canvas "${entry.canvasName}" (${entry.canvasId}) is attached to ${formatPlaneRefTarget(entry)}; detach, reattach, or remove that canvas first.`;
  }
  const names = entries.map(entry => `"${entry.canvasName}" (${entry.canvasId})`).join(', ');
  const planes = [...new Set(entries.map(formatPlaneRefTarget))].join(', ');
  return `Reference Canvases ${names} are attached to ${planes}; detach, reattach, or remove those canvases first.`;
}

/** Return any canvases whose `planeRef` points to one of `nodeIndices`. */
export function findAttachedCanvasPlanes(doc: StudioDoc, nodeIndices: ReadonlySet<number>): CanvasPlaneRefErrorEntry[] {
  if (!doc.canvases?.length || nodeIndices.size === 0) return [];
  const entries: CanvasPlaneRefErrorEntry[] = [];
  for (const canvas of doc.canvases) {
    if (canvas.planeRef === undefined || !nodeIndices.has(canvas.planeRef)) continue;
    const node = doc.nodes[canvas.planeRef];
    entries.push({
      canvasId: canvas.id,
      canvasName: canvas.name,
      planeRef: canvas.planeRef,
      planeLabel: node ? featureLabel(node, canvas.planeRef, doc.nodes) : undefined,
    });
  }
  return entries;
}

/** Format an atomic blocking error if any reference canvas is attached to `nodeIndices`. */
export function attachedCanvasPlaneError(doc: StudioDoc, nodeIndices: ReadonlySet<number>): string | null {
  const entries = findAttachedCanvasPlanes(doc, nodeIndices);
  return entries.length ? formatAttachedCanvasPlaneError(entries) : null;
}

/**
 * Remap surviving `doc.canvases[].planeRef` indices using baseline plane identity, refusing atomically
 * if any canvas points to a removed or non-construction plane node. Unbound canvases stay unchanged.
 */
export function remapDocCanvasPlaneRefs(doc: StudioDoc, options: RemapCanvasPlaneRefsOptions): RemapCanvasPlaneRefsResult {
  const current = doc.canvases;
  if (!current?.length) return { canvases: current, changed: false };
  const { beforeNodes, afterNodes, mapIndex, removed } = options;
  const problematicCanvases: CanvasPlaneRefErrorEntry[] = [];
  const nextCanvases: DocCanvas[] = [];
  let changed = false;

  for (const canvas of current) {
    if (canvas.planeRef === undefined) {
      nextCanvases.push(canvas);
      continue;
    }
    const oldRef = canvas.planeRef;
    const baseNode = beforeNodes?.[oldRef];
    const baseInvalid = removed?.has(oldRef) || (beforeNodes !== undefined && (!baseNode || !isConstructionPlaneNode(baseNode)));
    const mapped = baseInvalid ? undefined : mapIndex(oldRef);
    const nextNode = mapped !== undefined && Number.isInteger(mapped) && mapped >= 0 && mapped < afterNodes.length
      ? afterNodes[mapped]
      : undefined;
    const idMismatch = baseNode?.id !== undefined && nextNode?.id !== undefined
      && featureId(beforeNodes!, oldRef) !== featureId(afterNodes, mapped!);

    if (!nextNode || !isConstructionPlaneNode(nextNode) || idMismatch || mapped === undefined) {
      problematicCanvases.push({
        canvasId: canvas.id,
        canvasName: canvas.name,
        planeRef: oldRef,
        planeLabel: baseNode && beforeNodes ? featureLabel(baseNode, oldRef, beforeNodes) : undefined,
      });
      continue;
    }

    if (mapped === oldRef) {
      nextCanvases.push(canvas);
    } else {
      changed = true;
      nextCanvases.push({ ...canvas, planeRef: mapped });
    }
  }

  if (problematicCanvases.length) {
    return {
      error: formatAttachedCanvasPlaneError(problematicCanvases),
      problematicCanvases,
    };
  }
  return {
    canvases: changed ? nextCanvases : current,
    changed,
  };
}

/**
 * Explicitly detach a reference canvas from its construction plane, baking its frozen world `plane`
 * frame and clearing `planeRef` so the plane can be deleted safely without losing canvas placement.
 */
export function detachCanvasPlane(doc: StudioDoc, id: string, resolvedPlane?: DocPlane): StudioDoc {
  const existing = doc.canvases?.find(c => c.id === id);
  if (!existing) return doc;
  if (existing.planeRef === undefined && resolvedPlane === undefined) return doc;
  return updateCanvas(doc, id, {
    plane: normalizedDocPlane(resolvedPlane ?? existing.plane),
    planeRef: undefined,
    planeKind: existing.planeKind ?? 'construction',
  });
}

/** Explicitly reattach a reference canvas to an existing construction plane node in `doc`. */
export function reattachCanvasPlane(
  doc: StudioDoc,
  id: string,
  planeRef: number,
  resolvedPlane?: DocPlane,
): { doc: StudioDoc } | { error: string } {
  const existing = doc.canvases?.find(c => c.id === id);
  if (!existing) return { error: `Reference canvas "${id}" was not found.` };
  if (!Number.isInteger(planeRef) || planeRef < 0 || planeRef >= doc.nodes.length || !isConstructionPlaneNode(doc.nodes[planeRef])) {
    return { error: `Feature ${planeRef + 1} is not a construction plane.` };
  }
  return {
    doc: updateCanvas(doc, id, {
      planeRef,
      planeKind: 'construction',
      ...(resolvedPlane ? { plane: normalizedDocPlane(resolvedPlane) } : {}),
    }),
  };
}

export interface CanvasCalibrationSuccess {
  canvas: DocCanvas;
  previousDistanceMm: number;
  targetDistanceMm: number;
  scaleFactor: number;
}

/**
 * Rescale a Reference Canvas uniformly so the physical distance between two picked plane points
 * (`pointAPlane`, `pointBPlane` in canvas plane mm) equals `targetDistanceMm` cleanly.
 */
export function calibrateCanvasScale(
  canvas: DocCanvas,
  pointAPlane: readonly [number, number],
  pointBPlane: readonly [number, number],
  targetDistanceMm: number,
): CanvasCalibrationSuccess | { error: string } {
  if (!isFiniteNum(targetDistanceMm) || targetDistanceMm <= 1e-4 || targetDistanceMm > 1e6) {
    return ERR_TARGET_DISTANCE;
  }
  const previousDistanceMm = Math.hypot(pointBPlane[0] - pointAPlane[0], pointBPlane[1] - pointAPlane[1]);
  if (!Number.isFinite(previousDistanceMm) || previousDistanceMm <= 1e-6) {
    return ERR_DISTINCT_POINTS;
  }
  const scaleFactor = targetDistanceMm / previousDistanceMm;
  const nextScale = canvas.scale * scaleFactor;
  if (!Number.isFinite(nextScale) || nextScale <= 0) {
    return ERR_INVALID_SCALE;
  }
  return {
    canvas: { ...canvas, scale: nextScale },
    previousDistanceMm,
    targetDistanceMm,
    scaleFactor,
  };
}

/** Apply 2-point calibration immutably to a `DocCanvas` inside `doc` (ready for 1-step undo/redo). */
export function calibrateDocCanvas(
  doc: StudioDoc,
  id: string,
  pointAPlane: readonly [number, number],
  pointBPlane: readonly [number, number],
  targetDistanceMm: number,
): { doc: StudioDoc; canvas: DocCanvas; previousDistanceMm: number; targetDistanceMm: number; scaleFactor: number } | { error: string } {
  const existing = doc.canvases?.find(c => c.id === id);
  if (!existing) return { error: `Reference canvas "${id}" was not found.` };
  const calibrated = calibrateCanvasScale(existing, pointAPlane, pointBPlane, targetDistanceMm);
  if ('error' in calibrated) return calibrated;
  return {
    doc: withCanvas(doc, calibrated.canvas),
    ...calibrated,
  };
}

function checkDocPlane(value: unknown, where: string): Problem[] {
  const bad = (reason: string) => [problem('CANVAS_INPUT', `${where}: ${reason}`)];
  if (!isRecord(value)) return bad('plane must be an object');
  const extra = Object.keys(value).find(key => !PLANE_FIELDS.has(key));
  if (extra !== undefined) return bad(`unknown plane field ${extra}`);
  for (const key of PLANE_VECTOR_KEYS) {
    const vec = value[key];
    if (!Array.isArray(vec) || vec.length !== 3 || !isFiniteNum(vec[0]) || !isFiniteNum(vec[1]) || !isFiniteNum(vec[2])) {
      return bad(`plane.${key} must be [x, y, z] of three finite numbers`);
    }
  }
  const normal = value.normal as number[];
  const xAxis = value.xAxis as number[];
  const nLen = Math.hypot(normal[0], normal[1], normal[2]);
  const xLen = Math.hypot(xAxis[0], xAxis[1], xAxis[2]);
  if (!(nLen > 1e-9) || !(xLen > 1e-9)) {
    return bad('plane.normal and plane.xAxis must have positive finite length');
  }
  const orth = Math.abs(dot3([normal[0] / nLen, normal[1] / nLen, normal[2] / nLen], [xAxis[0] / xLen, xAxis[1] / xLen, xAxis[2] / xLen]));
  if (orth > 1e-3) {
    return bad('plane.normal and plane.xAxis must be orthogonal');
  }
  return [];
}

/** Validate persisted reference canvases fail-closed: empty when valid or absent, or first problem. */
export function checkCanvases(value: unknown, where = 'canvases', nodes?: readonly ModelNode[]): Problem[] {
  if (value === undefined) return [];
  const bad = (reason: string) => [problem('CANVAS_INPUT', `${where}: ${reason}`)];
  if (!Array.isArray(value)) return bad('expected an array of reference canvases');
  if (value.length > MAX_CANVASES) return bad(`at most ${MAX_CANVASES} reference canvases are supported`);
  const ids = new Set<string>();
  for (let index = 0; index < value.length; index++) {
    const item = value[index];
    const at = `${where}[${index}]`;
    const itemBad = (reason: string) => [problem('CANVAS_INPUT', `${at}: ${reason}`)];
    if (!isRecord(item)) return itemBad('expected a reference canvas object');
    const extra = Object.keys(item).find(key => !CANVAS_FIELDS.has(key));
    if (extra !== undefined) return itemBad(`unknown field ${extra}`);
    if (typeof item.id !== 'string' || !item.id.trim() || item.id !== item.id.trim() || item.id.length > MAX_CANVAS_ID_LENGTH) {
      return itemBad(`id must be a trimmed non-empty string up to ${MAX_CANVAS_ID_LENGTH} characters`);
    }
    if (ids.has(item.id)) return itemBad(`duplicate canvas id "${item.id}"`);
    ids.add(item.id);
    if (typeof item.name !== 'string' || !item.name.trim() || item.name !== item.name.trim() || item.name.length > MAX_CANVAS_NAME_LENGTH) {
      return itemBad(`name must be a trimmed non-empty string up to ${MAX_CANVAS_NAME_LENGTH} characters`);
    }
    if (typeof item.blob !== 'string' || !SHA256_RE.test(item.blob)) {
      return itemBad('blob must be a 64-character lowercase SHA-256 hex digest');
    }
    if (!isCanvasMimeType(item.mimeType)) {
      return itemBad('mimeType must be image/png, image/jpeg, or image/svg+xml');
    }
    if (typeof item.widthPx !== 'number' || !Number.isInteger(item.widthPx) || item.widthPx < 1 || item.widthPx > MAX_CANVAS_PIXEL_DIM) {
      return itemBad(`widthPx must be an integer in 1..${MAX_CANVAS_PIXEL_DIM}`);
    }
    if (typeof item.heightPx !== 'number' || !Number.isInteger(item.heightPx) || item.heightPx < 1 || item.heightPx > MAX_CANVAS_PIXEL_DIM) {
      return itemBad(`heightPx must be an integer in 1..${MAX_CANVAS_PIXEL_DIM}`);
    }
    const planeProblems = checkDocPlane(item.plane, `${at}.plane`);
    if (planeProblems.length) return planeProblems;
    if (item.planeRef !== undefined) {
      if (typeof item.planeRef !== 'number' || !Number.isInteger(item.planeRef) || item.planeRef < 0) {
        return itemBad('planeRef must be a non-negative integer node index');
      }
      if (item.planeKind !== undefined && item.planeKind !== 'construction') {
        return itemBad('planeKind must be "construction" when planeRef is specified');
      }
      if (nodes) {
        const refNode = nodes[item.planeRef];
        if (!refNode || !isConstructionPlaneNode(refNode)) {
          return itemBad(`planeRef ${item.planeRef} does not point to a construction plane node`);
        }
      }
    }
    if (item.planeKind !== undefined && (typeof item.planeKind !== 'string' || !PLANE_KINDS.has(item.planeKind as CanvasPlaneKind))) {
      return itemBad('planeKind must be xy, xz, yz, construction, or face');
    }
    if (!isFiniteNum(item.offsetX) || !isFiniteNum(item.offsetY)) {
      return itemBad('offsetX and offsetY must be finite numbers');
    }
    if (!isFiniteNum(item.rotationDeg)) {
      return itemBad('rotationDeg must be a finite number');
    }
    if (!isFiniteNum(item.scale) || item.scale <= 0) {
      return itemBad('scale must be a positive finite number');
    }
    if (!isFiniteNum(item.opacity) || item.opacity < 0 || item.opacity > 1) {
      return itemBad('opacity must be a finite number in [0, 1]');
    }
    for (const flag of CANVAS_BOOL_FLAGS) {
      if (item[flag] !== undefined && typeof item[flag] !== 'boolean') {
        return itemBad(`${flag} must be a boolean when specified`);
      }
    }
  }
  return [];
}

/** Validate reference canvases across the document tree, including placed instances and pending revisions. */
export function checkDocumentCanvases(doc: unknown, where = '', seen = new Set<object>()): Problem[] {
  if (!isRecord(doc) || seen.has(doc)) return [];
  seen.add(doc);
  const nodes = Array.isArray(doc.nodes) ? (doc.nodes as ModelNode[]) : undefined;
  const own = checkCanvases(doc.canvases, `${where}canvases`, nodes);
  if (own.length) return own;
  if (Array.isArray(doc.instances)) {
    for (let i = 0; i < doc.instances.length; i++) {
      const inst = doc.instances[i];
      if (!isRecord(inst)) continue;
      const sub = checkDocumentCanvases(inst.doc, `${where}instances[${i}].doc.`, seen);
      if (sub.length) return sub;
    }
  }
  if (isRecord(doc.pendingParts)) {
    for (const [key, entry] of Object.entries(doc.pendingParts)) {
      if (!isRecord(entry)) continue;
      const sub = checkDocumentCanvases(entry.doc, `${where}pendingParts.${key}.doc.`, seen);
      if (sub.length) return sub;
    }
  }
  return [];
}
