import type { MeshCamera } from '@barocss/gpu';
import { reviewRecord } from './review-state.js';
import type { ReadVec3, Vec3, ViewerGeometryRef } from './viewer-types.js';

export type ReviewPinSeverity = 'info' | 'warning' | 'issue';
export type ReviewDistanceUnit = 'mm' | 'in';
export type ReviewGhostDiffMode = 'overlay' | 'before' | 'after' | 'split';

export interface ReviewSpatialPin {
  readonly id: string;
  /** Pin anchor in native authored millimetres. */
  readonly anchorMM: readonly [number, number, number];
  /** Optional surface outward normal in native space. */
  readonly normalMM?: readonly [number, number, number];
  readonly title: string;
  readonly body: string;
  readonly author?: string;
  readonly severity: ReviewPinSeverity;
  readonly resolved: boolean;
  readonly entityRef?: ViewerGeometryRef;
  readonly createdAt: string;
}

export interface ReviewSpatialPinInput {
  readonly id?: string;
  readonly anchorMM: ReadVec3;
  readonly normalMM?: ReadVec3;
  readonly title: string;
  readonly body?: string;
  readonly author?: string;
  readonly severity?: ReviewPinSeverity;
  readonly resolved?: boolean;
  readonly entityRef?: ViewerGeometryRef;
  readonly createdAt?: string;
}

export interface ProjectedScreenPoint {
  readonly xCss: number;
  readonly yCss: number;
  /** Positive distance along camera view forward direction (scene units). */
  readonly depth: number;
  readonly inFront: boolean;
  readonly inFrustum: boolean;
}

export interface ProjectedSpatialPin {
  readonly pin: ReviewSpatialPin;
  readonly xCss: number;
  readonly yCss: number;
  readonly depth: number;
  readonly inFront: boolean;
  readonly inFrustum: boolean;
  readonly occluded: boolean;
  readonly selected: boolean;
}

export interface ReviewMeasurementOverlay {
  readonly id: string;
  readonly label?: string;
  readonly firstMM: readonly [number, number, number];
  readonly secondMM: readonly [number, number, number];
  readonly firstLabel: string;
  readonly secondLabel: string;
  readonly distanceMM: number;
  readonly unit: ReviewDistanceUnit;
  readonly entityA?: ViewerGeometryRef;
  readonly entityB?: ViewerGeometryRef;
}

export interface ReviewMeasurementInput {
  readonly id?: string;
  readonly label?: string;
  readonly firstMM: ReadVec3;
  readonly secondMM: ReadVec3;
  readonly firstLabel?: string;
  readonly secondLabel?: string;
  readonly unit?: ReviewDistanceUnit;
  readonly entityA?: ViewerGeometryRef;
  readonly entityB?: ViewerGeometryRef;
}

export interface ProjectedMeasurementOverlay {
  readonly measurement: ReviewMeasurementOverlay;
  readonly first: ProjectedScreenPoint & { readonly occluded: boolean };
  readonly second: ProjectedScreenPoint & { readonly occluded: boolean };
  readonly midXCss: number;
  readonly midYCss: number;
  readonly screenLengthPx: number;
  readonly lineOccluded: boolean;
  readonly formattedDistance: string;
}

export interface ReviewGhostDiffState {
  readonly active: boolean;
  readonly mode: ReviewGhostDiffMode;
  /** Ghost opacity for the "before" revision overlay in [0, 1]. */
  readonly opacity: number;
  /** Split-screen divider ratio in [0, 1] when `mode === 'split'`. */
  readonly splitRatio: number;
  readonly beforeColor: string;
  readonly afterColor: string;
  readonly beforeRevision: string | null;
  readonly afterRevision: string | null;
  readonly highlightChangedOnly: boolean;
}

export interface RevisionPartMetrics {
  readonly id: string;
  readonly name?: string;
  readonly volumeMM3: number;
  readonly boundsMM: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
}

export type RevisionPartChangeKind = 'added' | 'removed' | 'modified' | 'unchanged';

export interface RevisionPartDiff {
  readonly id: string;
  readonly name: string;
  readonly kind: RevisionPartChangeKind;
  readonly beforeVolumeMM3: number | null;
  readonly afterVolumeMM3: number | null;
  readonly volumeDeltaMM3: number;
  readonly volumeDeltaPct: number | null;
  readonly boundsDeltaMM: readonly [number, number, number];
}

export interface RevisionDiffSummary {
  readonly addedCount: number;
  readonly removedCount: number;
  readonly modifiedCount: number;
  readonly unchangedCount: number;
  readonly totalBeforeVolumeMM3: number;
  readonly totalAfterVolumeMM3: number;
  readonly totalVolumeDeltaMM3: number;
  readonly totalVolumeDeltaPct: number | null;
  readonly maxBoundsDeltaMM: readonly [number, number, number];
  readonly parts: readonly RevisionPartDiff[];
}

export interface ReviewOverlaySnapshot {
  readonly pins: readonly ReviewSpatialPin[];
  readonly selectedPinId: string | null;
  readonly measurements: readonly ReviewMeasurementOverlay[];
  readonly ghostDiff: ReviewGhostDiffState;
}

export interface ReviewOverlayProjectionCamera extends MeshCamera {
  readonly projection?: 'perspective' | 'orthographic';
  /** Full world height (in scene units) visible at target depth for orthographic projection. */
  readonly orthoHeight?: number;
}

export interface ReviewProjectionOptions {
  readonly mmToSceneUnit?: number;
  readonly isOccluded?: (pointMM: readonly [number, number, number], projected: ProjectedScreenPoint) => boolean;
}

export interface ReviewOverlayBundleV1 {
  readonly schema: 'barocss-viewer-review-overlay';
  readonly version: 1;
  readonly sceneId: string | null;
  readonly pins: readonly ReviewSpatialPin[];
  readonly measurements: readonly ReviewMeasurementOverlay[];
  readonly ghostDiff: ReviewGhostDiffState;
}

export interface ReviewOverlayController {
  getSnapshot(): ReviewOverlaySnapshot;
  subscribe(listener: () => void): () => void;
  addPin(input: ReviewSpatialPinInput): ReviewSpatialPin;
  updatePin(id: string, patch: Partial<Pick<ReviewSpatialPin, 'title' | 'body' | 'severity' | 'resolved' | 'author'>>): ReviewSpatialPin | null;
  resolvePin(id: string, resolved: boolean): ReviewSpatialPin | null;
  removePin(id: string): boolean;
  selectPin(id: string | null): void;
  clearPins(): void;
  addMeasurement(input: ReviewMeasurementInput): ReviewMeasurementOverlay;
  removeMeasurement(id: string): boolean;
  clearMeasurements(): void;
  setGhostDiff(patch: Partial<ReviewGhostDiffState>): ReviewGhostDiffState;
  toggleGhostDiff(): ReviewGhostDiffState;
  resetGhostDiff(): ReviewGhostDiffState;
  projectPins(camera: ReviewOverlayProjectionCamera, width: number, height: number, options?: ReviewProjectionOptions): ProjectedSpatialPin[];
  projectMeasurements(camera: ReviewOverlayProjectionCamera, width: number, height: number, options?: ReviewProjectionOptions): ProjectedMeasurementOverlay[];
  exportBundle(sceneId?: string | null): ReviewOverlayBundleV1;
  importBundle(raw: unknown, expectedSceneId?: string | null): ReviewOverlaySnapshot;
  reset(): void;
}

const MM_PER_INCH = 25.4;

export const DEFAULT_GHOST_DIFF_STATE: ReviewGhostDiffState = Object.freeze({
  active: false,
  mode: 'overlay',
  opacity: 0.35,
  splitRatio: 0.5,
  beforeColor: '#f43f5e',
  afterColor: '#10b981',
  beforeRevision: null,
  afterRevision: null,
  highlightChangedOnly: false,
});

function finiteVec3(v: ReadVec3, label: string): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(n => typeof n === 'number' && Number.isFinite(n))) {
    throw new RangeError(`${label} must be a finite [x, y, z] triple`);
  }
  return [v[0], v[1], v[2]];
}

function clamp01(value: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

function isSeverity(value: unknown): value is ReviewPinSeverity {
  return value === 'info' || value === 'warning' || value === 'issue';
}

function isGhostMode(value: unknown): value is ReviewGhostDiffMode {
  return value === 'overlay' || value === 'before' || value === 'after' || value === 'split';
}

function isUnit(value: unknown): value is ReviewDistanceUnit {
  return value === 'mm' || value === 'in';
}

/** Format a distance in millimetres (or converted inches) with trimmed trailing zeros. */
export function formatReviewDistance(valueMM: number | undefined, unit: ReviewDistanceUnit = 'mm', maxDecimals = 6): string {
  if (valueMM === undefined || !Number.isFinite(valueMM)) return '—';
  const scaled = unit === 'in' ? valueMM / MM_PER_INCH : valueMM;
  const safeDecimals = Number.isFinite(maxDecimals) ? Math.max(0, Math.min(12, Math.trunc(maxDecimals))) : 6;
  const fixed = scaled.toFixed(safeDecimals);
  const rounded = fixed.includes('.') && !fixed.includes('e') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
  return rounded === '-0' ? '0' : rounded;
}

const INVALID_PROJECTED_SCREEN_POINT: ProjectedScreenPoint = Object.freeze({
  xCss: Number.NaN,
  yCss: Number.NaN,
  depth: Number.NaN,
  inFront: false,
  inFrustum: false,
});

/**
 * Project a 3D point in authored millimetres into viewport CSS pixel coordinates using a
 * right-handed `MeshCamera` (supporting both perspective and orthographic views).
 */
export function projectWorldPointToScreen(
  pointMM: ReadVec3,
  camera: ReviewOverlayProjectionCamera,
  width: number,
  height: number,
  mmToSceneUnit = 0.001,
): ProjectedScreenPoint {
  if (
    !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0
    || !pointMM.every(Number.isFinite)
    || !camera.eye.every(Number.isFinite)
    || !camera.target.every(Number.isFinite)
    || !camera.up.every(Number.isFinite)
    || !Number.isFinite(camera.near) || !Number.isFinite(camera.far) || !(camera.near < camera.far)
    || !Number.isFinite(camera.fovY) || !(camera.fovY > 0 && camera.fovY < 180)
  ) {
    return { ...INVALID_PROJECTED_SCREEN_POINT };
  }
  const scale = Number.isFinite(mmToSceneUnit) && mmToSceneUnit > 0 ? mmToSceneUnit : 0.001;
  const px = pointMM[0] * scale;
  const py = pointMM[1] * scale;
  const pz = pointMM[2] * scale;

  const fx0 = camera.target[0] - camera.eye[0];
  const fy0 = camera.target[1] - camera.eye[1];
  const fz0 = camera.target[2] - camera.eye[2];
  const fLen = Math.hypot(fx0, fy0, fz0);
  if (!(Number.isFinite(fLen) && fLen > 1e-12)) {
    return { ...INVALID_PROJECTED_SCREEN_POINT };
  }
  const fx = fx0 / fLen, fy = fy0 / fLen, fz = fz0 / fLen;

  // right = normalize(forward x up)
  const rx0 = fy * camera.up[2] - fz * camera.up[1];
  const ry0 = fz * camera.up[0] - fx * camera.up[2];
  const rz0 = fx * camera.up[1] - fy * camera.up[0];
  const rLen = Math.hypot(rx0, ry0, rz0);
  if (!(Number.isFinite(rLen) && rLen > 1e-12)) {
    return { ...INVALID_PROJECTED_SCREEN_POINT };
  }
  const rx = rx0 / rLen, ry = ry0 / rLen, rz = rz0 / rLen;

  // trueUp = right x forward
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  const dx = px - camera.eye[0];
  const dy = py - camera.eye[1];
  const dz = pz - camera.eye[2];

  const vx = dx * rx + dy * ry + dz * rz;
  const vy = dx * ux + dy * uy + dz * uz;
  const depth = dx * fx + dy * fy + dz * fz;
  if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(depth)) {
    return { ...INVALID_PROJECTED_SCREEN_POINT };
  }

  const aspect = width / height;
  const fovRad = (camera.fovY * Math.PI) / 180;
  const halfTan = Math.tan(fovRad / 2);

  let ndcX: number;
  let ndcY: number;
  let inFront: boolean;

  if (camera.projection === 'orthographic') {
    const rawOrtho = camera.orthoHeight;
    const halfH = (rawOrtho !== undefined && Number.isFinite(rawOrtho) && rawOrtho > 0 ? rawOrtho : 2 * fLen * halfTan) / 2;
    const halfW = halfH * aspect;
    if (!(Number.isFinite(halfH) && halfH > 1e-12 && Number.isFinite(halfW) && halfW > 1e-12)) {
      return { ...INVALID_PROJECTED_SCREEN_POINT };
    }
    ndcX = vx / halfW;
    ndcY = vy / halfH;
    inFront = depth >= camera.near && depth <= camera.far;
  } else {
    inFront = depth > Math.max(1e-9, camera.near);
    if (!inFront || !(Number.isFinite(halfTan) && halfTan > 1e-12)) {
      return { xCss: Number.NaN, yCss: Number.NaN, depth, inFront: false, inFrustum: false };
    }
    ndcX = vx / (depth * halfTan * aspect);
    ndcY = vy / (depth * halfTan);
  }

  const xCss = (ndcX * 0.5 + 0.5) * width;
  const yCss = (0.5 - ndcY * 0.5) * height;
  if (!Number.isFinite(xCss) || !Number.isFinite(yCss)) {
    return { ...INVALID_PROJECTED_SCREEN_POINT };
  }
  const inFrustum = inFront && depth <= camera.far && ndcX >= -1 && ndcX <= 1 && ndcY >= -1 && ndcY <= 1;
  return { xCss, yCss, depth, inFront, inFrustum };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Compute a deterministic Before/After revision summary across named part metrics
 * (added, removed, modified, unchanged parts, volume deltas, and bounding-box envelope delta).
 */
export function computeRevisionDiffSummary(
  beforeParts: readonly RevisionPartMetrics[],
  afterParts: readonly RevisionPartMetrics[],
  toleranceMM = 1e-3,
): RevisionDiffSummary {
  const safeToleranceMM = Number.isFinite(toleranceMM) && toleranceMM >= 0 ? toleranceMM : 1e-3;
  const beforeMap = new Map(beforeParts.map(p => [p.id, p]));
  const afterMap = new Map(afterParts.map(p => [p.id, p]));
  const allIds = [...new Set([...beforeParts.map(p => p.id), ...afterParts.map(p => p.id)])].sort();

  const parts: RevisionPartDiff[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let modifiedCount = 0;
  let unchangedCount = 0;
  let totalBeforeVolumeMM3 = 0;
  let totalAfterVolumeMM3 = 0;
  let maxDx = 0, maxDy = 0, maxDz = 0;

  const isFiniteVec3 = (v: readonly [number, number, number] | undefined): boolean =>
    Array.isArray(v) && v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
  const isFiniteBounds = (bounds: RevisionPartMetrics['boundsMM'] | undefined): boolean =>
    !!bounds && isFiniteVec3(bounds.min) && isFiniteVec3(bounds.max);
  const bumpMax = (cur: number, next: number): number => (Number.isFinite(next) ? Math.max(cur, next) : cur);

  for (const id of allIds) {
    const b = beforeMap.get(id);
    const a = afterMap.get(id);
    if (b && Number.isFinite(b.volumeMM3)) totalBeforeVolumeMM3 += b.volumeMM3;
    if (a && Number.isFinite(a.volumeMM3)) totalAfterVolumeMM3 += a.volumeMM3;

    if (!b && a) {
      addedCount++;
      const aBoundsOk = isFiniteBounds(a.boundsMM);
      const span: [number, number, number] = aBoundsOk
        ? [
            round3(Math.abs(a.boundsMM.max[0] - a.boundsMM.min[0])),
            round3(Math.abs(a.boundsMM.max[1] - a.boundsMM.min[1])),
            round3(Math.abs(a.boundsMM.max[2] - a.boundsMM.min[2])),
          ]
        : [Number.NaN, Number.NaN, Number.NaN];
      maxDx = bumpMax(maxDx, span[0]);
      maxDy = bumpMax(maxDy, span[1]);
      maxDz = bumpMax(maxDz, span[2]);
      const aVol = Number.isFinite(a.volumeMM3) ? round3(a.volumeMM3) : Number.NaN;
      parts.push({
        id,
        name: a.name ?? id,
        kind: 'added',
        beforeVolumeMM3: null,
        afterVolumeMM3: aVol,
        volumeDeltaMM3: aVol,
        volumeDeltaPct: null,
        boundsDeltaMM: span,
      });
      continue;
    }

    if (b && !a) {
      removedCount++;
      const bBoundsOk = isFiniteBounds(b.boundsMM);
      const span: [number, number, number] = bBoundsOk
        ? [
            round3(Math.abs(b.boundsMM.max[0] - b.boundsMM.min[0])),
            round3(Math.abs(b.boundsMM.max[1] - b.boundsMM.min[1])),
            round3(Math.abs(b.boundsMM.max[2] - b.boundsMM.min[2])),
          ]
        : [Number.NaN, Number.NaN, Number.NaN];
      maxDx = bumpMax(maxDx, span[0]);
      maxDy = bumpMax(maxDy, span[1]);
      maxDz = bumpMax(maxDz, span[2]);
      const bVolOk = Number.isFinite(b.volumeMM3);
      parts.push({
        id,
        name: b.name ?? id,
        kind: 'removed',
        beforeVolumeMM3: bVolOk ? round3(b.volumeMM3) : Number.NaN,
        afterVolumeMM3: null,
        volumeDeltaMM3: bVolOk ? round3(-b.volumeMM3) : Number.NaN,
        volumeDeltaPct: bVolOk && b.volumeMM3 > 0 ? -100 : null,
        boundsDeltaMM: span,
      });
      continue;
    }

    const before = b!;
    const after = a!;
    const volumesFinite = Number.isFinite(before.volumeMM3) && Number.isFinite(after.volumeMM3);
    const boundsFinite = isFiniteBounds(before.boundsMM) && isFiniteBounds(after.boundsMM);
    const axisDelta = (axis: 0 | 1 | 2): number => {
      const bMin = before.boundsMM?.min?.[axis];
      const bMax = before.boundsMM?.max?.[axis];
      const aMin = after.boundsMM?.min?.[axis];
      const aMax = after.boundsMM?.max?.[axis];
      if (!Number.isFinite(bMin) || !Number.isFinite(bMax) || !Number.isFinite(aMin) || !Number.isFinite(aMax)) {
        return Number.NaN;
      }
      return Math.max(Math.abs(aMin - bMin), Math.abs(aMax - bMax));
    };
    const dx = axisDelta(0);
    const dy = axisDelta(1);
    const dz = axisDelta(2);
    const volDelta = volumesFinite ? after.volumeMM3 - before.volumeMM3 : Number.NaN;
    const volTol = Math.max(1e-4, safeToleranceMM * safeToleranceMM);
    const metricsFinite =
      volumesFinite
      && boundsFinite
      && Number.isFinite(dx)
      && Number.isFinite(dy)
      && Number.isFinite(dz)
      && Number.isFinite(volDelta);
    const changed =
      !metricsFinite
      || dx > safeToleranceMM
      || dy > safeToleranceMM
      || dz > safeToleranceMM
      || Math.abs(volDelta) > volTol;
    if (changed) modifiedCount++;
    else unchangedCount++;

    const boundsDelta: [number, number, number] = [
      Number.isFinite(dx) ? round3(dx) : Number.NaN,
      Number.isFinite(dy) ? round3(dy) : Number.NaN,
      Number.isFinite(dz) ? round3(dz) : Number.NaN,
    ];
    maxDx = bumpMax(maxDx, boundsDelta[0]);
    maxDy = bumpMax(maxDy, boundsDelta[1]);
    maxDz = bumpMax(maxDz, boundsDelta[2]);
    parts.push({
      id,
      name: after.name ?? before.name ?? id,
      kind: changed ? 'modified' : 'unchanged',
      beforeVolumeMM3: Number.isFinite(before.volumeMM3) ? round3(before.volumeMM3) : Number.NaN,
      afterVolumeMM3: Number.isFinite(after.volumeMM3) ? round3(after.volumeMM3) : Number.NaN,
      volumeDeltaMM3: Number.isFinite(volDelta) ? round3(volDelta) : Number.NaN,
      volumeDeltaPct: volumesFinite && before.volumeMM3 > 1e-9 && Number.isFinite(volDelta)
        ? round3((volDelta / before.volumeMM3) * 100)
        : null,
      boundsDeltaMM: boundsDelta,
    });
  }

  const totalVolumeDeltaMM3 = round3(totalAfterVolumeMM3 - totalBeforeVolumeMM3);
  const totalVolumeDeltaPct = totalBeforeVolumeMM3 > 1e-9
    ? round3(((totalAfterVolumeMM3 - totalBeforeVolumeMM3) / totalBeforeVolumeMM3) * 100)
    : null;

  return {
    addedCount,
    removedCount,
    modifiedCount,
    unchangedCount,
    totalBeforeVolumeMM3: round3(totalBeforeVolumeMM3),
    totalAfterVolumeMM3: round3(totalAfterVolumeMM3),
    totalVolumeDeltaMM3,
    totalVolumeDeltaPct,
    maxBoundsDeltaMM: [round3(maxDx), round3(maxDy), round3(maxDz)],
    parts,
  };
}

function validatePlainString(value: unknown, label: string, maxLen = 512): string {
  if (typeof value !== 'string' || value.length > maxLen) {
    throw new RangeError(`${label} must be a string within ${maxLen} characters`);
  }
  return value;
}

function validateOptionalEntityRef(raw: unknown, label: string): ViewerGeometryRef | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype) {
    throw new RangeError(`${label} must be a plain object`);
  }
  const kindDesc = Object.getOwnPropertyDescriptor(raw, 'kind');
  if (!kindDesc?.enumerable || !('value' in kindDesc)) throw new RangeError(`${label}.kind must be data`);
  if (kindDesc.value === 'surface') {
    const rec = reviewRecord(raw, ['kind', 'modelId', 'surfaceId'], label);
    return {
      kind: 'surface',
      modelId: validatePlainString(rec.modelId, `${label}.modelId`, 128),
      surfaceId: validatePlainString(rec.surfaceId, `${label}.surfaceId`, 128),
    };
  }
  if (kindDesc.value === 'curve') {
    const rec = reviewRecord(raw, ['kind', 'modelId', 'curveId'], label);
    return {
      kind: 'curve',
      modelId: validatePlainString(rec.modelId, `${label}.modelId`, 128),
      curveId: validatePlainString(rec.curveId, `${label}.curveId`, 128),
    };
  }
  throw new RangeError(`${label}.kind must be "surface" or "curve"`);
}

function validatePlainVec3(raw: unknown, label: string): Vec3 {
  if (!Array.isArray(raw) || Object.getPrototypeOf(raw) !== Array.prototype || raw.length !== 3 || Reflect.ownKeys(raw).length !== 4) {
    throw new RangeError(`${label} must be a plain [x, y, z] array`);
  }
  const out: number[] = [];
  for (let i = 0; i < 3; i++) {
    const d = Object.getOwnPropertyDescriptor(raw, String(i));
    if (!d?.enumerable || !('value' in d) || typeof d.value !== 'number' || !Number.isFinite(d.value)) {
      throw new RangeError(`${label}[${i}] must be a finite number`);
    }
    out.push(d.value);
  }
  return [out[0], out[1], out[2]];
}

function parsePinEntry(raw: unknown, index: number): ReviewSpatialPin {
  if (!raw || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype) {
    throw new RangeError(`pins[${index}] must be a plain object`);
  }
  const allowed = new Set(['id', 'anchorMM', 'normalMM', 'title', 'body', 'author', 'severity', 'resolved', 'entityRef', 'createdAt']);
  const keys = Reflect.ownKeys(raw);
  if (!keys.every(k => typeof k === 'string' && allowed.has(k))) {
    throw new RangeError(`pins[${index}] has unsupported fields`);
  }
  const read = (k: string): unknown => {
    const d = Object.getOwnPropertyDescriptor(raw, k);
    if (!d) return undefined;
    if (!d.enumerable || !('value' in d)) throw new RangeError(`pins[${index}].${k} must be data`);
    return d.value;
  };
  const id = validatePlainString(read('id'), `pins[${index}].id`, 128);
  if (!id.trim()) throw new RangeError(`pins[${index}].id must be non-empty`);
  const title = validatePlainString(read('title'), `pins[${index}].title`, 240);
  const body = validatePlainString(read('body'), `pins[${index}].body`, 4000);
  const severity = read('severity');
  if (!isSeverity(severity)) throw new RangeError(`pins[${index}].severity is invalid`);
  const resolved = read('resolved');
  if (typeof resolved !== 'boolean') throw new RangeError(`pins[${index}].resolved must be boolean`);
  const createdAt = validatePlainString(read('createdAt'), `pins[${index}].createdAt`, 64);
  const authorRaw = read('author');
  const author = authorRaw === undefined ? undefined : validatePlainString(authorRaw, `pins[${index}].author`, 128);
  const anchorMM = validatePlainVec3(read('anchorMM'), `pins[${index}].anchorMM`);
  const normalRaw = read('normalMM');
  const normalMM = normalRaw === undefined ? undefined : validatePlainVec3(normalRaw, `pins[${index}].normalMM`);
  const entityRef = validateOptionalEntityRef(read('entityRef'), `pins[${index}].entityRef`);
  return {
    id,
    anchorMM,
    ...(normalMM ? { normalMM } : {}),
    title,
    body,
    ...(author !== undefined ? { author } : {}),
    severity,
    resolved,
    ...(entityRef ? { entityRef } : {}),
    createdAt,
  };
}

function parseMeasurementEntry(raw: unknown, index: number): ReviewMeasurementOverlay {
  if (!raw || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype) {
    throw new RangeError(`measurements[${index}] must be a plain object`);
  }
  const allowed = new Set(['id', 'label', 'firstMM', 'secondMM', 'firstLabel', 'secondLabel', 'distanceMM', 'unit', 'entityA', 'entityB']);
  const keys = Reflect.ownKeys(raw);
  if (!keys.every(k => typeof k === 'string' && allowed.has(k))) {
    throw new RangeError(`measurements[${index}] has unsupported fields`);
  }
  const read = (k: string): unknown => {
    const d = Object.getOwnPropertyDescriptor(raw, k);
    if (!d) return undefined;
    if (!d.enumerable || !('value' in d)) throw new RangeError(`measurements[${index}].${k} must be data`);
    return d.value;
  };
  const id = validatePlainString(read('id'), `measurements[${index}].id`, 128);
  if (!id.trim()) throw new RangeError(`measurements[${index}].id must be non-empty`);
  const firstMM = validatePlainVec3(read('firstMM'), `measurements[${index}].firstMM`);
  const secondMM = validatePlainVec3(read('secondMM'), `measurements[${index}].secondMM`);
  const firstLabel = validatePlainString(read('firstLabel'), `measurements[${index}].firstLabel`, 64);
  const secondLabel = validatePlainString(read('secondLabel'), `measurements[${index}].secondLabel`, 64);
  const unit = read('unit');
  if (!isUnit(unit)) throw new RangeError(`measurements[${index}].unit must be "mm" or "in"`);
  const labelRaw = read('label');
  const label = labelRaw === undefined ? undefined : validatePlainString(labelRaw, `measurements[${index}].label`, 160);
  const entityA = validateOptionalEntityRef(read('entityA'), `measurements[${index}].entityA`);
  const entityB = validateOptionalEntityRef(read('entityB'), `measurements[${index}].entityB`);
  const distanceMM = Math.hypot(secondMM[0] - firstMM[0], secondMM[1] - firstMM[1], secondMM[2] - firstMM[2]);
  return {
    id,
    ...(label !== undefined ? { label } : {}),
    firstMM,
    secondMM,
    firstLabel,
    secondLabel,
    distanceMM,
    unit,
    ...(entityA ? { entityA } : {}),
    ...(entityB ? { entityB } : {}),
  };
}

function parseGhostDiffState(raw: unknown): ReviewGhostDiffState {
  const rec = reviewRecord(
    raw,
    ['active', 'mode', 'opacity', 'splitRatio', 'beforeColor', 'afterColor', 'beforeRevision', 'afterRevision', 'highlightChangedOnly'],
    'Review ghostDiff',
  );
  if (typeof rec.active !== 'boolean') throw new RangeError('ghostDiff.active must be boolean');
  if (!isGhostMode(rec.mode)) throw new RangeError('ghostDiff.mode is invalid');
  if (typeof rec.opacity !== 'number' || !Number.isFinite(rec.opacity)) throw new RangeError('ghostDiff.opacity must be finite');
  if (typeof rec.splitRatio !== 'number' || !Number.isFinite(rec.splitRatio)) throw new RangeError('ghostDiff.splitRatio must be finite');
  if (!isHexColor(rec.beforeColor)) throw new RangeError('ghostDiff.beforeColor must be #rrggbb');
  if (!isHexColor(rec.afterColor)) throw new RangeError('ghostDiff.afterColor must be #rrggbb');
  if (rec.beforeRevision !== null && typeof rec.beforeRevision !== 'string') throw new RangeError('ghostDiff.beforeRevision must be string or null');
  if (rec.afterRevision !== null && typeof rec.afterRevision !== 'string') throw new RangeError('ghostDiff.afterRevision must be string or null');
  if (typeof rec.highlightChangedOnly !== 'boolean') throw new RangeError('ghostDiff.highlightChangedOnly must be boolean');
  return {
    active: rec.active,
    mode: rec.mode,
    opacity: clamp01(rec.opacity, DEFAULT_GHOST_DIFF_STATE.opacity),
    splitRatio: clamp01(rec.splitRatio, DEFAULT_GHOST_DIFF_STATE.splitRatio),
    beforeColor: rec.beforeColor,
    afterColor: rec.afterColor,
    beforeRevision: rec.beforeRevision,
    afterRevision: rec.afterRevision,
    highlightChangedOnly: rec.highlightChangedOnly,
  };
}

/**
 * Create a framework-agnostic collaborative review overlay controller managing
 * 3D spatial pins, multi-measurement overlays, and Before/After revision ghost diff state.
 * Designed for direct use with React 19 `useSyncExternalStore` across `cad-viewer`,
 * `cad-studio`, and `@barocss/cad-react` embeds.
 */
export function createReviewOverlayController(initial?: {
  pins?: readonly ReviewSpatialPinInput[];
  measurements?: readonly ReviewMeasurementInput[];
  ghostDiff?: Partial<ReviewGhostDiffState>;
}): ReviewOverlayController {
  let pinSeq = 1;
  let measureSeq = 1;
  let pins: ReviewSpatialPin[] = [];
  let selectedPinId: string | null = null;
  let measurements: ReviewMeasurementOverlay[] = [];
  let ghostDiff: ReviewGhostDiffState = {
    ...DEFAULT_GHOST_DIFF_STATE,
    ...(initial?.ghostDiff ? {
      ...(typeof initial.ghostDiff.active === 'boolean' ? { active: initial.ghostDiff.active } : {}),
      ...(isGhostMode(initial.ghostDiff.mode) ? { mode: initial.ghostDiff.mode } : {}),
      ...(initial.ghostDiff.opacity !== undefined ? { opacity: clamp01(initial.ghostDiff.opacity, DEFAULT_GHOST_DIFF_STATE.opacity) } : {}),
      ...(initial.ghostDiff.splitRatio !== undefined ? { splitRatio: clamp01(initial.ghostDiff.splitRatio, DEFAULT_GHOST_DIFF_STATE.splitRatio) } : {}),
      ...(isHexColor(initial.ghostDiff.beforeColor) ? { beforeColor: initial.ghostDiff.beforeColor } : {}),
      ...(isHexColor(initial.ghostDiff.afterColor) ? { afterColor: initial.ghostDiff.afterColor } : {}),
      ...(initial.ghostDiff.beforeRevision !== undefined ? { beforeRevision: initial.ghostDiff.beforeRevision } : {}),
      ...(initial.ghostDiff.afterRevision !== undefined ? { afterRevision: initial.ghostDiff.afterRevision } : {}),
      ...(typeof initial.ghostDiff.highlightChangedOnly === 'boolean' ? { highlightChangedOnly: initial.ghostDiff.highlightChangedOnly } : {}),
    } : {}),
  };

  const listeners = new Set<() => void>();
  let snapshot: ReviewOverlaySnapshot = { pins, selectedPinId, measurements, ghostDiff };

  const emit = () => {
    snapshot = { pins, selectedPinId, measurements, ghostDiff };
    for (const listener of [...listeners]) listener();
  };

  const normalizePinInput = (input: ReviewSpatialPinInput): ReviewSpatialPin => {
    const id = input.id?.trim() || `pin-${pinSeq++}`;
    const anchorMM = finiteVec3(input.anchorMM, 'Pin anchorMM');
    const normalMM = input.normalMM ? finiteVec3(input.normalMM, 'Pin normalMM') : undefined;
    const title = input.title.trim();
    if (!title) throw new RangeError('Pin title must be non-empty');
    return {
      id,
      anchorMM,
      ...(normalMM ? { normalMM } : {}),
      title,
      body: input.body ?? '',
      ...(input.author !== undefined ? { author: input.author } : {}),
      severity: input.severity ?? 'info',
      resolved: input.resolved ?? false,
      ...(input.entityRef ? { entityRef: input.entityRef } : {}),
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
  };

  const normalizeMeasurementInput = (input: ReviewMeasurementInput): ReviewMeasurementOverlay => {
    const id = input.id?.trim() || `measure-${measureSeq++}`;
    const firstMM = finiteVec3(input.firstMM, 'Measurement firstMM');
    const secondMM = finiteVec3(input.secondMM, 'Measurement secondMM');
    const distanceMM = Math.hypot(secondMM[0] - firstMM[0], secondMM[1] - firstMM[1], secondMM[2] - firstMM[2]);
    return {
      id,
      ...(input.label !== undefined ? { label: input.label } : {}),
      firstMM,
      secondMM,
      firstLabel: input.firstLabel ?? 'A',
      secondLabel: input.secondLabel ?? 'B',
      distanceMM,
      unit: input.unit ?? 'mm',
      ...(input.entityA ? { entityA: input.entityA } : {}),
      ...(input.entityB ? { entityB: input.entityB } : {}),
    };
  };

  if (initial?.pins?.length) {
    pins = initial.pins.map(normalizePinInput);
  }
  if (initial?.measurements?.length) {
    measurements = initial.measurements.map(normalizeMeasurementInput);
  }
  snapshot = { pins, selectedPinId, measurements, ghostDiff };

  return {
    getSnapshot() {
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    addPin(input) {
      const pin = normalizePinInput(input);
      if (pins.some(existing => existing.id === pin.id)) {
        throw new RangeError(`Duplicate pin id "${pin.id}"`);
      }
      pins = [...pins, pin];
      selectedPinId = pin.id;
      emit();
      return pin;
    },
    updatePin(id, patch) {
      const idx = pins.findIndex(p => p.id === id);
      if (idx < 0) return null;
      const cur = pins[idx];
      const nextTitle = patch.title !== undefined ? patch.title.trim() : cur.title;
      if (!nextTitle) throw new RangeError('Pin title must be non-empty');
      const next: ReviewSpatialPin = {
        ...cur,
        title: nextTitle,
        body: patch.body !== undefined ? patch.body : cur.body,
        severity: patch.severity !== undefined ? patch.severity : cur.severity,
        resolved: patch.resolved !== undefined ? patch.resolved : cur.resolved,
        ...(patch.author !== undefined ? { author: patch.author } : cur.author !== undefined ? { author: cur.author } : {}),
      };
      if (
        next.title === cur.title
        && next.body === cur.body
        && next.severity === cur.severity
        && next.resolved === cur.resolved
        && next.author === cur.author
      ) {
        return cur;
      }
      pins = pins.map((p, i) => (i === idx ? next : p));
      emit();
      return next;
    },
    resolvePin(id, resolved) {
      return this.updatePin(id, { resolved });
    },
    removePin(id) {
      const next = pins.filter(p => p.id !== id);
      if (next.length === pins.length) return false;
      pins = next;
      if (selectedPinId === id) selectedPinId = null;
      emit();
      return true;
    },
    selectPin(id) {
      const normalized = id !== null && pins.some(p => p.id === id) ? id : null;
      if (normalized === selectedPinId) return;
      selectedPinId = normalized;
      emit();
    },
    clearPins() {
      if (!pins.length && selectedPinId === null) return;
      pins = [];
      selectedPinId = null;
      emit();
    },
    addMeasurement(input) {
      const entry = normalizeMeasurementInput(input);
      if (measurements.some(existing => existing.id === entry.id)) {
        throw new RangeError(`Duplicate measurement id "${entry.id}"`);
      }
      measurements = [...measurements, entry];
      emit();
      return entry;
    },
    removeMeasurement(id) {
      const next = measurements.filter(m => m.id !== id);
      if (next.length === measurements.length) return false;
      measurements = next;
      emit();
      return true;
    },
    clearMeasurements() {
      if (!measurements.length) return;
      measurements = [];
      emit();
    },
    setGhostDiff(patch) {
      const next: ReviewGhostDiffState = {
        active: typeof patch.active === 'boolean' ? patch.active : ghostDiff.active,
        mode: isGhostMode(patch.mode) ? patch.mode : ghostDiff.mode,
        opacity: patch.opacity !== undefined ? clamp01(patch.opacity, ghostDiff.opacity) : ghostDiff.opacity,
        splitRatio: patch.splitRatio !== undefined ? clamp01(patch.splitRatio, ghostDiff.splitRatio) : ghostDiff.splitRatio,
        beforeColor: isHexColor(patch.beforeColor) ? patch.beforeColor : ghostDiff.beforeColor,
        afterColor: isHexColor(patch.afterColor) ? patch.afterColor : ghostDiff.afterColor,
        beforeRevision: patch.beforeRevision !== undefined ? patch.beforeRevision : ghostDiff.beforeRevision,
        afterRevision: patch.afterRevision !== undefined ? patch.afterRevision : ghostDiff.afterRevision,
        highlightChangedOnly: typeof patch.highlightChangedOnly === 'boolean' ? patch.highlightChangedOnly : ghostDiff.highlightChangedOnly,
      };
      if (
        next.active === ghostDiff.active
        && next.mode === ghostDiff.mode
        && next.opacity === ghostDiff.opacity
        && next.splitRatio === ghostDiff.splitRatio
        && next.beforeColor === ghostDiff.beforeColor
        && next.afterColor === ghostDiff.afterColor
        && next.beforeRevision === ghostDiff.beforeRevision
        && next.afterRevision === ghostDiff.afterRevision
        && next.highlightChangedOnly === ghostDiff.highlightChangedOnly
      ) {
        return ghostDiff;
      }
      ghostDiff = next;
      emit();
      return ghostDiff;
    },
    toggleGhostDiff() {
      return this.setGhostDiff({ active: !ghostDiff.active });
    },
    resetGhostDiff() {
      return this.setGhostDiff(DEFAULT_GHOST_DIFF_STATE);
    },
    projectPins(camera, width, height, options) {
      const scale = options?.mmToSceneUnit ?? 0.001;
      const isOccluded = options?.isOccluded;
      return pins.map(pin => {
        const proj = projectWorldPointToScreen(pin.anchorMM, camera, width, height, scale);
        const occluded = proj.inFront && isOccluded ? Boolean(isOccluded(pin.anchorMM, proj)) : false;
        return {
          pin,
          xCss: proj.xCss,
          yCss: proj.yCss,
          depth: proj.depth,
          inFront: proj.inFront,
          inFrustum: proj.inFrustum,
          occluded,
          selected: pin.id === selectedPinId,
        };
      });
    },
    projectMeasurements(camera, width, height, options) {
      const scale = options?.mmToSceneUnit ?? 0.001;
      const isOccluded = options?.isOccluded;
      return measurements.map(measurement => {
        const p1 = projectWorldPointToScreen(measurement.firstMM, camera, width, height, scale);
        const p2 = projectWorldPointToScreen(measurement.secondMM, camera, width, height, scale);
        const occ1 = p1.inFront && isOccluded ? Boolean(isOccluded(measurement.firstMM, p1)) : false;
        const occ2 = p2.inFront && isOccluded ? Boolean(isOccluded(measurement.secondMM, p2)) : false;
        const valid = p1.inFront && p2.inFront && Number.isFinite(p1.xCss) && Number.isFinite(p2.xCss);
        const midXCss = valid ? (p1.xCss + p2.xCss) / 2 : Number.NaN;
        const midYCss = valid ? (p1.yCss + p2.yCss) / 2 : Number.NaN;
        const screenLengthPx = valid ? Math.hypot(p2.xCss - p1.xCss, p2.yCss - p1.yCss) : 0;
        const unitLabel = measurement.unit === 'in' ? 'in' : 'mm';
        return {
          measurement,
          first: { ...p1, occluded: occ1 },
          second: { ...p2, occluded: occ2 },
          midXCss,
          midYCss,
          screenLengthPx,
          lineOccluded: occ1 || occ2,
          formattedDistance: `${formatReviewDistance(measurement.distanceMM, measurement.unit, 3)} ${unitLabel}`,
        };
      });
    },
    exportBundle(sceneId = null) {
      return {
        schema: 'barocss-viewer-review-overlay',
        version: 1,
        sceneId,
        pins: pins.map(p => ({ ...p, anchorMM: [...p.anchorMM] as [number, number, number], ...(p.normalMM ? { normalMM: [...p.normalMM] as [number, number, number] } : {}) })),
        measurements: measurements.map(m => ({ ...m, firstMM: [...m.firstMM] as [number, number, number], secondMM: [...m.secondMM] as [number, number, number] })),
        ghostDiff: { ...ghostDiff },
      };
    },
    importBundle(raw, expectedSceneId) {
      const rec = reviewRecord(raw, ['schema', 'version', 'sceneId', 'pins', 'measurements', 'ghostDiff'], 'Review overlay bundle');
      if (rec.schema !== 'barocss-viewer-review-overlay' || rec.version !== 1) {
        throw new RangeError('Unsupported review overlay bundle schema or version');
      }
      if (rec.sceneId !== null && typeof rec.sceneId !== 'string') {
        throw new RangeError('Review overlay bundle sceneId must be string or null');
      }
      if (expectedSceneId !== undefined && rec.sceneId !== expectedSceneId) {
        throw new RangeError('Review overlay bundle sceneId does not match the loaded scene');
      }
      if (!Array.isArray(rec.pins) || Object.getPrototypeOf(rec.pins) !== Array.prototype) {
        throw new RangeError('Review overlay bundle pins must be a plain array');
      }
      if (!Array.isArray(rec.measurements) || Object.getPrototypeOf(rec.measurements) !== Array.prototype) {
        throw new RangeError('Review overlay bundle measurements must be a plain array');
      }
      const nextPins = rec.pins.map((item, i) => parsePinEntry(item, i));
      const pinIds = new Set<string>();
      for (const p of nextPins) {
        if (pinIds.has(p.id)) throw new RangeError(`Duplicate pin id "${p.id}" in review bundle`);
        pinIds.add(p.id);
      }
      const nextMeasurements = rec.measurements.map((item, i) => parseMeasurementEntry(item, i));
      const measureIds = new Set<string>();
      for (const m of nextMeasurements) {
        if (measureIds.has(m.id)) throw new RangeError(`Duplicate measurement id "${m.id}" in review bundle`);
        measureIds.add(m.id);
      }
      const nextGhost = parseGhostDiffState(rec.ghostDiff);
      pins = nextPins;
      selectedPinId = null;
      measurements = nextMeasurements;
      ghostDiff = nextGhost;
      emit();
      return snapshot;
    },
    reset() {
      if (!pins.length && selectedPinId === null && !measurements.length && ghostDiff === DEFAULT_GHOST_DIFF_STATE) {
        return;
      }
      pins = [];
      selectedPinId = null;
      measurements = [];
      ghostDiff = DEFAULT_GHOST_DIFF_STATE;
      emit();
    },
  };
}
