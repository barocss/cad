import { ownRecord, freezeGpuData } from './gpu-data.js';
import { validateMeshGeometry } from './mesh-packet.js';
import type { CoplanarBooleanBufferOptions } from '../boolean/coplanar-boolean-buffers.js';

export function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw new RangeError('Boolean buffers: ' + message);
}
function copyNativeMeshValue(
  value: unknown,
  depth: number,
  state: { remaining: number; readonly ancestors: Set<object> },
): unknown {
  requireValue(--state.remaining >= 0 && depth <= 40, 'own-value/depth budget exceeded');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') { requireValue(Number.isFinite(value), 'finite numbers required'); return value; }
  if (typeof value === 'string') { requireValue(value.length <= 262144, 'string budget exceeded'); return value; }
  requireValue(value !== null && typeof value === 'object', 'plain own data required');
  requireValue(!state.ancestors.has(value), 'ancestor cycles refused');
  const array = Array.isArray(value), prototype = Object.getPrototypeOf(value);
  requireValue(array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null, 'foreign prototype refused');
  const keys = Reflect.ownKeys(value);
  requireValue(keys.length <= (array ? 8193 : 64), 'field/array budget exceeded');
  const descriptors = Object.getOwnPropertyDescriptors(value) as Record<string, PropertyDescriptor>;
  requireValue(keys.every(key => typeof key === 'string' && 'value' in descriptors[key] &&
    (array && key === 'length' || descriptors[key].enumerable)), 'accessors/symbols/hidden fields refused');
  state.ancestors.add(value);
  try {
    if (array) {
      const length = descriptors.length.value as number;
      requireValue(Number.isInteger(length) && length >= 0 && length <= 8192 && keys.length === length + 1, 'bounded dense array required');
      const result: unknown[] = [];
      for (let i = 0; i < length; i++) {
        requireValue(Object.hasOwn(descriptors, String(i)), 'sparse/extra array fields refused');
        result.push(copyNativeMeshValue(descriptors[String(i)].value, depth + 1, state));
      }
      return result;
    }
    return Object.fromEntries((keys as string[]).map(key => [key, copyNativeMeshValue(descriptors[key].value, depth + 1, state)]));
  } finally { state.ancestors.delete(value); }
}

/** Match the producer's bounded own-data envelope before reading authored fields. */
export function snapshotNativeMesh(input: unknown): unknown {
  return copyNativeMeshValue(input, 0, { remaining: 1048576, ancestors: new Set<object>() });
}
export function nativeMeshBufferOptions(input: unknown): CoplanarBooleanBufferOptions {
  let data: Record<string, unknown>;
  try { data = ownRecord(snapshotNativeMesh(input), ['mmToSceneUnit', 'translate']); }
  catch (cause) { throw new RangeError('Boolean buffers: invalid own options', { cause }); }
  requireValue(typeof data.mmToSceneUnit === 'number' && Number.isFinite(data.mmToSceneUnit) && data.mmToSceneUnit > 0,
    'mmToSceneUnit must be finite and positive');
  requireValue(Array.isArray(data.translate) && data.translate.length === 3 &&
    data.translate.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1000), 'translate requires three finite values within ±1000');
  return freezeGpuData({ mmToSceneUnit: data.mmToSceneUnit, translate: data.translate as [number, number, number] });
}

export type NativeBufferBounds = { min: [number, number, number]; max: [number, number, number] } | null;
export function nativeXYZBuffers(values: number[], settings: CoplanarBooleanBufferOptions): Float32Array {
  const len = values.length;
  const positions = new Float32Array(len);
  const scale = settings.mmToSceneUnit;
  const t0 = settings.translate[0], t1 = settings.translate[1], t2 = settings.translate[2];
  const full = len - (len % 3);
  for (let i = 0; i < full; i += 3) {
    const v0 = values[i], s0 = v0 * scale;
    requireValue(Number.isFinite(s0) && (v0 === 0 || s0 !== 0), 'unsafe scale overflow/underflow');
    const c0 = s0 + t0;
    requireValue(Number.isFinite(c0) && Math.abs(c0) <= 1000, 'position exceeds finite scene bounds');
    positions[i] = c0;
    requireValue(Number.isFinite(positions[i]) && (c0 === 0 || positions[i] !== 0), 'unsafe Float32 conversion');

    const v1 = values[i + 1], s1 = v1 * scale;
    requireValue(Number.isFinite(s1) && (v1 === 0 || s1 !== 0), 'unsafe scale overflow/underflow');
    const c1 = s1 + t1;
    requireValue(Number.isFinite(c1) && Math.abs(c1) <= 1000, 'position exceeds finite scene bounds');
    positions[i + 1] = c1;
    requireValue(Number.isFinite(positions[i + 1]) && (c1 === 0 || positions[i + 1] !== 0), 'unsafe Float32 conversion');

    const v2 = values[i + 2], s2 = v2 * scale;
    requireValue(Number.isFinite(s2) && (v2 === 0 || s2 !== 0), 'unsafe scale overflow/underflow');
    const c2 = s2 + t2;
    requireValue(Number.isFinite(c2) && Math.abs(c2) <= 1000, 'position exceeds finite scene bounds');
    positions[i + 2] = c2;
    requireValue(Number.isFinite(positions[i + 2]) && (c2 === 0 || positions[i + 2] !== 0), 'unsafe Float32 conversion');
  }
  for (let i = full; i < len; i++) {
    const scaled = values[i] * scale;
    requireValue(Number.isFinite(scaled) && (values[i] === 0 || scaled !== 0), 'unsafe scale overflow/underflow');
    const converted = scaled + settings.translate[i % 3];
    requireValue(Number.isFinite(converted) && Math.abs(converted) <= 1000, 'position exceeds finite scene bounds');
    positions[i] = converted;
    requireValue(Number.isFinite(positions[i]) && (converted === 0 || positions[i] !== 0), 'unsafe Float32 conversion');
  }
  return positions;
}
export function nativeBufferBounds(positions: Float32Array): NativeBufferBounds {
  const len = positions.length;
  if (!len) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const full = len - (len % 3);
  for (let i = 0; i < full; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const min: [number, number, number] = [minX, minY, minZ];
  const max: [number, number, number] = [maxX, maxY, maxZ];
  for (let i = full; i < len; i++) {
    const axis = i % 3;
    if (positions[i] < min[axis]) min[axis] = positions[i];
    if (positions[i] > max[axis]) max[axis] = positions[i];
  }
  return freezeGpuData({ min, max });
}
export function nativeMeshGeometryBuffers(mesh: {positionsMM: number[]; normals: number[]; indices: number[]}, settings: CoplanarBooleanBufferOptions) {
  const positions = nativeXYZBuffers(mesh.positionsMM, settings);
  const normals = new Float32Array(mesh.normals), indices = new Uint16Array(mesh.indices);
  validateMeshGeometry(positions, normals, indices, 'Boolean display');
  return { positions, normals, indices, bounds: nativeBufferBounds(positions) };
}
export function requireDistinctBufferPoints(positions: Float32Array, a: number, b: number): void {
  const a3 = a * 3, b3 = b * 3;
  requireValue(
    positions[a3] !== positions[b3] || positions[a3 + 1] !== positions[b3 + 1] || positions[a3 + 2] !== positions[b3 + 2],
    'Float32 boundary collapsed',
  );
}
