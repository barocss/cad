import type { BaroCadNativeCapacityV1 } from '@barocss/cad-interop/native';
import type { MeshCamera, MeshLighting } from '@barocss/gpu';
import { check, geometryKey, refKey, subtract, viewerCurveId } from './viewer-math.js';
import { VIEWER_POSE_LIMITS } from './viewer-types.js';
import type { ViewerFallbackMode, ViewerRenderBackend } from './fallback-presenter.js';
import type { ViewerBackendPreference } from './cpu-renderer.js';
import type {
  NativeLoadOptions,
  Quat,
  Vec3,
  ViewerCurveEntry,
  ViewerDeviceEvent,
  ViewerGeometryMotionBinding,
  ViewerGeometryRef,
  ViewerMotionBinding,
  ViewerNativeCurveLoadOptions,
  ViewerNativeCurveLoadOptionsV1,
  ViewerNativeCurveParameter,
  ViewerNativeCurvePoint,
  ViewerNativePoint,
  ViewerNativePointDistance,
  ViewerNativePointInput,
  ViewerNativeSurfaceParameter,
  ViewerNativeSurfacePoint,
  ViewerOptions,
  ViewerPacket,
  ViewerPoseFrame,
  ViewerRef,
} from './viewer-types.js';

export const PALETTE: Vec3[] = [[0.14, 0.58, 0.86], [0.95, 0.57, 0.22], [0.36, 0.72, 0.49], [0.72, 0.48, 0.87]];
export const SELECTED_COLOR: Vec3 = [1, 0.94, 0.38];
export const INITIAL_CAMERA: MeshCamera = { eye: [0, 0, 6], target: [0, 0, 0], up: [0, 1, 0], fovY: 45, near: 0.01, far: 100 };
export const ID = /^[A-Za-z_][A-Za-z0-9_-]{0,127}$/;
export const MODEL_ID = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
export const MOTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const FLUID_TAG = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;

export function ownRecord(input: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  check(input !== null && typeof input === 'object' && Object.getPrototypeOf(input) === Object.prototype,
    `${label} must be plain data`);
  const actual = Reflect.ownKeys(input);
  check(actual.length === keys.length && actual.every(key => typeof key === 'string' && keys.includes(key)),
    `${label} has missing or unsupported fields`);
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    check(descriptor && descriptor.enumerable && 'value' in descriptor, `${label}.${key} must be data`);
    result[key] = descriptor.value;
  }
  return result;
}

export function finite(value: unknown, label: string, min: number, max: number): number {
  check(typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max,
    `${label} must be finite in ${min}..${max}`);
  return value;
}

export function vector(input: unknown, label: string, min: number, max: number): Vec3 {
  check(Array.isArray(input) && Object.getPrototypeOf(input) === Array.prototype && input.length === 3
    && Reflect.ownKeys(input).length === 4, `${label} must be a dense XYZ array`);
  return [0, 1, 2].map(index => {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    check(descriptor && descriptor.enumerable && 'value' in descriptor, `${label} must contain data`);
    return finite(descriptor.value, label, min, max);
  }) as Vec3;
}

export function denseArray(input: unknown, length: number, label: string): unknown[] {
  check(Array.isArray(input) && Object.getPrototypeOf(input) === Array.prototype
    && input.length === length && Reflect.ownKeys(input).length === length + 1, `${label} must be a dense array`);
  return Array.from({ length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    check(descriptor && descriptor.enumerable && 'value' in descriptor, `${label}[${index}] must be data`);
    return descriptor.value;
  });
}

export function quaternion(input: unknown): Quat {
  const values = denseArray(input, 4, 'Motion rotation').map(value => finite(value, 'Motion rotation', -1, 1)) as Quat;
  check(Math.abs(Math.hypot(...values) - 1) <= VIEWER_POSE_LIMITS.quaternionNormTolerance,
    'Motion rotation must be a unit XYZW quaternion');
  return values;
}

export function motionId(input: unknown, label: string): string {
  check(typeof input === 'string' && MOTION_ID.test(input), `${label} must be a bounded Motion identifier`);
  return input;
}

export function parseMotionFrame(input: unknown): ViewerPoseFrame {
  const data = ownRecord(input, ['contextId', 'timeSeconds', 'poses'], 'Motion frame');
  const contextId = motionId(data.contextId, 'Motion contextId');
  const timeSeconds = finite(data.timeSeconds, 'Motion timeSeconds', 0, VIEWER_POSE_LIMITS.durationSeconds);
  check(Array.isArray(data.poses) && data.poses.length >= 1 && data.poses.length <= 4,
    'Motion frame needs 1..4 poses');
  const poses = denseArray(data.poses, data.poses.length, 'Motion poses').map((inputPose, index) => {
    check(inputPose !== null && typeof inputPose === 'object' && Object.getPrototypeOf(inputPose) === Object.prototype,
      `Motion pose ${index} must be plain data`);
    const keys = Reflect.ownKeys(inputPose);
    check(keys.includes('targetId') && keys.every(key => typeof key === 'string'
      && ['targetId', 'translation', 'rotation', 'scale'].includes(key)), 'Motion pose has unsupported fields');
    const pose = ownRecord(inputPose, keys as string[], 'Motion pose');
    return { targetId: motionId(pose.targetId, 'Motion targetId'),
      ...(Object.hasOwn(pose, 'translation') ? { translation: vector(pose.translation, 'Motion translation',
        -VIEWER_POSE_LIMITS.translation, VIEWER_POSE_LIMITS.translation) } : {}),
      ...(Object.hasOwn(pose, 'rotation') ? { rotation: quaternion(pose.rotation) } : {}),
      ...(Object.hasOwn(pose, 'scale') ? { scale: vector(pose.scale, 'Motion scale',
        VIEWER_POSE_LIMITS.scaleMin, VIEWER_POSE_LIMITS.scaleMax) } : {}) };
  });
  check(new Set(poses.map(pose => pose.targetId)).size === poses.length, 'Duplicate Motion targetId');
  return { contextId, timeSeconds, poses };
}

export function parseLighting(input: unknown): MeshLighting {
  const data = ownRecord(input,
    ['ambientStrength', 'directionalStrength', 'direction'], 'Viewer lighting');
  const ambientStrength = finite(data.ambientStrength, 'Ambient strength', 0, 1);
  const directionalStrength = finite(data.directionalStrength, 'Directional strength', 0, 1);
  check(ambientStrength + directionalStrength <= 1, 'Lighting strengths must sum to at most 1');
  const direction = vector(data.direction, 'Light direction', -1000, 1000);
  check(Math.hypot(...direction) > 0, 'Light direction must be nonzero');
  return { ambientStrength, directionalStrength, direction };
}

const VALID_FALLBACK_MODES = new Set<string>(['none', 'auto', 'webgl2', 'cpu', '2d-canvas']);
const VALID_BACKENDS = new Set<string>(['auto', 'webgpu', 'webgl2', 'cpu']);

export function parseViewerOptions(input: unknown): ViewerOptions {
  check(input !== null && typeof input === 'object' && Object.getPrototypeOf(input) === Object.prototype,
    'Viewer options must be plain data');
  const hasLighting = Object.hasOwn(input, 'lighting');
  const hasDeviceEvent = Object.hasOwn(input, 'onDeviceEvent');
  const hasBackend = Object.hasOwn(input, 'backend');
  const hasFallback = Object.hasOwn(input, 'fallback');
  const hasBackendSelected = Object.hasOwn(input, 'onBackendSelected');
  const keys = ['mmToSceneUnit', 'background'];
  if (hasLighting) keys.push('lighting');
  if (hasDeviceEvent) keys.push('onDeviceEvent');
  if (hasBackend) keys.push('backend');
  if (hasFallback) keys.push('fallback');
  if (hasBackendSelected) keys.push('onBackendSelected');
  const value = ownRecord(input, keys, 'Viewer options');
  const lighting = hasLighting ? parseLighting(value.lighting) : undefined;
  check(!hasDeviceEvent || typeof value.onDeviceEvent === 'function', 'Viewer onDeviceEvent must be a function');
  check(!hasBackend || (typeof value.backend === 'string' && VALID_BACKENDS.has(value.backend)),
    'Viewer backend must be one of auto, webgpu, webgl2, or cpu');
  check(!hasFallback || (typeof value.fallback === 'string' && VALID_FALLBACK_MODES.has(value.fallback)),
    'Viewer fallback must be one of none, auto, webgl2, cpu, or 2d-canvas');
  check(!hasBackendSelected || typeof value.onBackendSelected === 'function',
    'Viewer onBackendSelected must be a function');
  return { mmToSceneUnit: finite(value.mmToSceneUnit, 'mmToSceneUnit', 1e-6, 1),
    background: vector(value.background, 'background', 0, 1),
    ...(lighting ? { lighting } : {}),
    ...(hasDeviceEvent ? { onDeviceEvent: value.onDeviceEvent as (event: ViewerDeviceEvent) => void } : {}),
    ...(hasBackend ? { backend: value.backend as ViewerBackendPreference } : {}),
    ...(hasFallback ? { fallback: value.fallback as ViewerFallbackMode } : {}),
    ...(hasBackendSelected ? { onBackendSelected: value.onBackendSelected as (backend: ViewerRenderBackend, reason: string | null) => void } : {}) };
}

export function parseNativeOptions(input: unknown):
  NativeLoadOptions | ViewerNativeCurveLoadOptions | ViewerNativeCurveLoadOptionsV1 {
  check(input !== null && typeof input === 'object' && Object.getPrototypeOf(input) === Object.prototype,
    'Native options must be plain data');
  const hasCurves = Object.hasOwn(input, 'curveDisplay');
  const value = ownRecord(input, hasCurves
    ? ['sourceVersion', 'countU', 'countV', 'curveDisplay']
    : ['sourceVersion', 'countU', 'countV'], 'Native options');
  check(value.sourceVersion === 0, 'Only sourceVersion 0 is supported');
  const countU = finite(value.countU, 'countU', 2, 17), countV = finite(value.countV, 'countV', 2, 17);
  check(Number.isInteger(countU) && Number.isInteger(countV), 'Grid counts must be integers');
  if (!hasCurves) return { sourceVersion: 0, countU, countV };
  check(value.curveDisplay !== null && typeof value.curveDisplay === 'object'
    && Object.getPrototypeOf(value.curveDisplay) === Object.prototype,
  'Curve display options must be plain data');
  const wide = Object.hasOwn(value.curveDisplay, 'version');
  const display = ownRecord(value.curveDisplay, wide
    ? ['version', 'chordToleranceMM', 'maxSegments', 'maxDepth']
    : ['chordToleranceMM', 'maxSegments', 'maxDepth'], 'Curve display options');
  if (wide) check(display.version === 1, 'Only Curve display version 1 is supported');
  const chordToleranceMM = finite(display.chordToleranceMM, 'chordToleranceMM', 1e-7, 1000);
  const maxSegments = finite(display.maxSegments, 'maxSegments', 1, wide ? 4092 : 1024);
  const maxDepth = finite(display.maxDepth, 'maxDepth', 0, 16);
  check(Number.isInteger(maxSegments) && Number.isInteger(maxDepth), 'Curve display budgets must be integers');
  return { sourceVersion: 0, countU, countV,
    curveDisplay: wide ? { version: 1, chordToleranceMM, maxSegments, maxDepth }
      : { chordToleranceMM, maxSegments, maxDepth } };
}

/** Assembly may explicitly opt in to the Loader's complete-source capacity profile. */
export function parseAssemblyNativeOptions(input: unknown):
  (NativeLoadOptions | ViewerNativeCurveLoadOptions | ViewerNativeCurveLoadOptionsV1)
    & { nativeCapacity?: BaroCadNativeCapacityV1 } {
  if (!input || typeof input !== 'object' || !Object.hasOwn(input, 'nativeCapacity'))
    return parseNativeOptions(input);
  const hasCurves = Object.hasOwn(input, 'curveDisplay');
  const value = ownRecord(input, hasCurves
    ? ['sourceVersion', 'countU', 'countV', 'curveDisplay', 'nativeCapacity']
    : ['sourceVersion', 'countU', 'countV', 'nativeCapacity'], 'Assembly native options');
  const capacity = ownRecord(value.nativeCapacity, ['version', 'maximumObjects'], 'Assembly native capacity');
  check(capacity.version === 1 && capacity.maximumObjects === 16,
    'Assembly native capacity requires version 1 and maximumObjects 16');
  const base = { sourceVersion: value.sourceVersion, countU: value.countU, countV: value.countV,
    ...(hasCurves ? { curveDisplay: value.curveDisplay } : {}) };
  return { ...parseNativeOptions(base), nativeCapacity: { version: 1, maximumObjects: 16 } };
}

export function parseRef(input: unknown): ViewerRef {
  const value = ownRecord(input, ['modelId', 'surfaceId'], 'Surface reference');
  check(typeof value.modelId === 'string' && MODEL_ID.test(value.modelId), 'modelId must be a bounded ASCII identifier');
  check(typeof value.surfaceId === 'string' && ID.test(value.surfaceId), 'surfaceId must be a bounded ASCII identifier');
  return { modelId: value.modelId, surfaceId: value.surfaceId };
}

export function parseGeometryRef(input: unknown): ViewerGeometryRef {
  check(input !== null && typeof input === 'object' && Object.getPrototypeOf(input) === Object.prototype,
    'Geometry reference must be plain data');
  const descriptor = Object.getOwnPropertyDescriptor(input, 'kind');
  check(descriptor && descriptor.enumerable && 'value' in descriptor,
    'Geometry reference kind must be data');
  if (descriptor.value === 'surface') {
    const value = ownRecord(input, ['kind', 'modelId', 'surfaceId'], 'Surface geometry reference');
    return { kind: 'surface', ...parseRef({ modelId: value.modelId, surfaceId: value.surfaceId }) };
  }
  check(descriptor.value === 'curve', 'Geometry reference kind must be surface or curve');
  const value = ownRecord(input, ['kind', 'modelId', 'curveId'], 'Curve geometry reference');
  check(typeof value.modelId === 'string' && MODEL_ID.test(value.modelId), 'modelId must be a bounded ASCII identifier');
  check(typeof value.curveId === 'string' && ID.test(value.curveId), 'curveId must be a bounded ASCII identifier');
  return { kind: 'curve', modelId: value.modelId, curveId: value.curveId };
}

export function parseNativeParameter(input: unknown): ViewerNativeSurfaceParameter {
  const value = ownRecord(input, ['modelId', 'surfaceId', 'u', 'v'], 'Native Surface parameter');
  const ref = parseRef({ modelId: value.modelId, surfaceId: value.surfaceId });
  check(typeof value.u === 'number' && Number.isFinite(value.u)
    && typeof value.v === 'number' && Number.isFinite(value.v), 'Native U/V parameters must be finite');
  return { ...ref, u: value.u, v: value.v };
}

export function parseNativeCurveParameter(input: unknown): ViewerNativeCurveParameter {
  const value = ownRecord(input, ['modelId', 'curveId', 't'], 'Native Curve parameter');
  check(typeof value.modelId === 'string' && MODEL_ID.test(value.modelId), 'modelId must be a bounded ASCII identifier');
  check(typeof value.curveId === 'string' && ID.test(value.curveId), 'curveId must be a bounded ASCII identifier');
  check(typeof value.t === 'number' && Number.isFinite(value.t), 'Native Curve parameter must be finite');
  return { modelId: value.modelId, curveId: value.curveId, t: value.t };
}

export function parseNativePointInput(input: unknown): ViewerNativePointInput {
  check(input !== null && typeof input === 'object' && Object.getPrototypeOf(input) === Object.prototype,
    'Native point must be plain data');
  const descriptor = Object.getOwnPropertyDescriptor(input, 'kind');
  check(descriptor && descriptor.enumerable && 'value' in descriptor, 'Native point kind must be data');
  if (descriptor.value === 'surface') {
    const value = ownRecord(input, ['kind', 'modelId', 'surfaceId', 'u', 'v'], 'Native Surface point');
    return { kind: 'surface', ...parseNativeParameter({
      modelId: value.modelId, surfaceId: value.surfaceId, u: value.u, v: value.v }) };
  }
  check(descriptor.value === 'curve', 'Native point kind must be surface or curve');
  const value = ownRecord(input, ['kind', 'modelId', 'curveId', 't'], 'Native Curve point');
  return { kind: 'curve', ...parseNativeCurveParameter({
    modelId: value.modelId, curveId: value.curveId, t: value.t }) };
}

export function tagSurfacePoint(point: ViewerNativeSurfacePoint): ViewerNativePoint {
  return { kind: 'surface', ref: { ...point.ref }, u: point.u, v: point.v,
    pointMM: [...point.pointMM] as Vec3 };
}

export function tagCurvePoint(point: ViewerNativeCurvePoint): ViewerNativePoint {
  return { kind: 'curve', ref: { ...point.ref }, t: point.t, pointMM: [...point.pointMM] as Vec3 };
}

export function nativeDistance(first: ViewerNativePoint, second: ViewerNativePoint): ViewerNativePointDistance {
  const distanceMM = Math.hypot(...subtract(first.pointMM, second.pointMM));
  check(Number.isFinite(distanceMM), 'Native point distance is not finite');
  return { first, second, distanceMM, metric: 'straight-line',
    space: 'native-authored', certification: 'not-certified' };
}

export function parseMotionBindings(input: unknown, frame: ViewerPoseFrame, packets: ViewerPacket[]): ViewerMotionBinding[] {
  const bindings = denseArray(input, packets.length, 'Motion bindings').map(raw => {
    const value = ownRecord(raw, ['contextId', 'targetId', 'ref'], 'Motion binding');
    const contextId = motionId(value.contextId, 'Binding contextId');
    check(contextId === frame.contextId, 'Binding contextId differs from Motion frame');
    return { contextId, targetId: motionId(value.targetId, 'Binding targetId'), ref: parseRef(value.ref) };
  });
  const targets = new Set(bindings.map(binding => binding.targetId));
  const refs = new Set(bindings.map(binding => refKey(binding.ref)));
  check(targets.size === bindings.length && refs.size === bindings.length, 'Motion bindings must be one-to-one');
  check(frame.poses.length === bindings.length && frame.poses.every(pose => targets.has(pose.targetId)),
    'Motion frame must cover every bound target exactly once');
  check(packets.every(packet => refs.has(refKey({ modelId: packet.modelId, surfaceId: packet.packet.surfaceId }))),
    'Motion bindings must cover every Viewer surface exactly once');
  return bindings;
}

export function parseGeometryMotionBindings(input: unknown, frame: ViewerPoseFrame,
  packets: ViewerPacket[], curves: ViewerCurveEntry[]): ViewerGeometryMotionBinding[] {
  const count = packets.length + curves.length;
  const bindings = denseArray(input, count, 'Geometry Motion bindings').map(raw => {
    const value = ownRecord(raw, ['contextId', 'targetId', 'ref'], 'Geometry Motion binding');
    const contextId = motionId(value.contextId, 'Binding contextId');
    check(contextId === frame.contextId, 'Binding contextId differs from Motion frame');
    return { contextId, targetId: motionId(value.targetId, 'Binding targetId'),
      ref: parseGeometryRef(value.ref) };
  });
  const targets = new Set(bindings.map(binding => binding.targetId));
  const refs = new Set(bindings.map(binding => geometryKey(binding.ref)));
  check(targets.size === count && refs.size === count, 'Geometry Motion bindings must be one-to-one');
  check(frame.poses.length === count && frame.poses.every(pose => targets.has(pose.targetId)),
    'Motion frame must cover every bound target exactly once');
  check(packets.every(entry => refs.has(geometryKey({ kind: 'surface', modelId: entry.modelId,
    surfaceId: entry.packet.surfaceId })))
    && curves.every(entry => refs.has(geometryKey({ kind: 'curve', modelId: entry.modelId,
      curveId: viewerCurveId(entry) }))),
  'Geometry Motion bindings must cover every displayed object exactly once');
  return bindings;
}
