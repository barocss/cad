import { clipArray, clipArrayLength, clipIdentifier, clipNumber } from './engine-clip-validation-internal.js';
import { BarocssError } from '../core/barocss-error.js';
import { ownRecord } from '../mesh/gpu-data.js';
import { prepareEngineScene } from './engine-scene.js';
import type { EngineSceneV0, PreparedEngineScene } from './engine-scene.js';
import type { Vec3 } from '../core/geometry-types.js';
type Quat = [number, number, number, number];

export const EngineTransformClipDiagnosticCode = Object.freeze({
  INPUT: 'INPUT', VERSION: 'VERSION', BUDGET: 'BUDGET', REFERENCE: 'REFERENCE',
  RANGE: 'RANGE', SCENE: 'SCENE', FRAME: 'FRAME',
} as const);
export type EngineTransformClipDiagnosticCode = typeof EngineTransformClipDiagnosticCode[keyof typeof EngineTransformClipDiagnosticCode];
export class EngineTransformClipError extends BarocssError {
  constructor(readonly code: EngineTransformClipDiagnosticCode, detail: string, cause?: unknown) {
    super(code, 'Engine transform clip: ' + detail, cause === undefined ? { maxLength: 1024 } : { cause, maxLength: 1024 });
    this.name = 'EngineTransformClipError';
  }
}
export interface EngineTransformKeyV0 { time: number; translation: Vec3; rotationXYZW: Quat; scale: Vec3 }
export interface EngineTransformTrackV0 { nodeId: string; keys: EngineTransformKeyV0[] }
export interface EngineTransformClipV0 {
  format: 'barocss-gpu-engine-transform-clip'; version: 0; id: string; sceneId: string;
  coordinateSystem: 'right-handed-y-up'; positionUnit: 'scene'; timeUnit: 'seconds';
  rotationOrder: 'xyzw'; interpolation: 'linear-trs-shortest-path-nlerp'; tracks: EngineTransformTrackV0[];
}
export interface EngineTransformClipRequestV0 {
  format: 'barocss-gpu-engine-transform-clip-request'; version: 0; time: number;
}
export interface SampledEngineTransformClip {
  readonly originalScene: EngineSceneV0;
  readonly clip: EngineTransformClipV0;
  readonly request: EngineTransformClipRequestV0;
  /** Derived complete scene plan; original source and keys remain separate from mutable F32 buffers. */
  readonly scene: PreparedEngineScene;
}
const CODE = EngineTransformClipDiagnosticCode;
function check(value: unknown, code: EngineTransformClipDiagnosticCode, detail: string): asserts value {
  if (!value) throw new EngineTransformClipError(code, detail);
}
function request(input: unknown): EngineTransformClipRequestV0 {
  const data = ownRecord(input, ['format', 'version', 'time']);
  check(data.format === 'barocss-gpu-engine-transform-clip-request' && data.version === 0,
    CODE.VERSION, 'Only transform clip request0 is supported');
  return Object.freeze({ format: 'barocss-gpu-engine-transform-clip-request', version: 0,
    time: clipNumber(check, data.time, 0, 3600, 'Request time') });
}
function clip(input: unknown): EngineTransformClipV0 {
  const data = ownRecord(input, ['format', 'version', 'id', 'sceneId', 'coordinateSystem',
    'positionUnit', 'timeUnit', 'rotationOrder', 'interpolation', 'tracks']);
  check(data.format === 'barocss-gpu-engine-transform-clip' && data.version === 0
    && data.coordinateSystem === 'right-handed-y-up' && data.positionUnit === 'scene'
    && data.timeUnit === 'seconds' && data.rotationOrder === 'xyzw' && data.interpolation === 'linear-trs-shortest-path-nlerp', CODE.VERSION,
  'Only clip0, right-handed-y-up/scene/seconds/xyzw and linear local translations/scales and shortest-path-nlerp local rotations are supported');
  const id = clipIdentifier(check, data.id), sceneId = clipIdentifier(check, data.sceneId);
  let total = 0;
  const rows = clipArray(check, data.tracks, 0, 32).map(input => {
    const row = ownRecord(input, ['nodeId', 'keys']), nodeId = clipIdentifier(check, row.nodeId);
    total += clipArrayLength(check, row.keys, 1, 32);
    check(total <= 512, CODE.BUDGET, 'Aggregate key count exceeds 512');
    return { nodeId, input: row.keys };
  });
  // Every per-track and aggregate length is admitted before copying key values.
  const tracks = rows.map(row => {
    let previous: number | undefined;
    const keys = clipArray(check, row.input, 1, 32).map(input => {
      const data = ownRecord(input, ['time', 'translation', 'rotationXYZW', 'scale']);
      const time = clipNumber(check, data.time, 0, 3600, 'Key time');
      check(previous === undefined || time > previous && time - previous >= 1e-6,
        CODE.RANGE, 'Key times require strict increasing order and separation of at least 1e-6 seconds');
      previous = time;
      const translation = vector(data.translation, -1000, 1000, 'Local translation');
      const rotationXYZW = quaternion(data.rotationXYZW);
      const scale = vector(data.scale, .01, 100, 'Local scale');
      for (const value of [translation, rotationXYZW, scale]) Object.freeze(value);
      return Object.freeze({ time, translation, rotationXYZW, scale });
    });
    Object.freeze(keys); return Object.freeze({ nodeId: row.nodeId, keys });
  });
  Object.freeze(tracks);
  return Object.freeze({ format: 'barocss-gpu-engine-transform-clip', version: 0, id, sceneId,
    coordinateSystem: 'right-handed-y-up', positionUnit: 'scene', timeUnit: 'seconds', rotationOrder: 'xyzw', interpolation: 'linear-trs-shortest-path-nlerp', tracks });
}
function vector(input: unknown, minimum: number, maximum: number, label: string): Vec3 {
  check(clipArrayLength(check, input, 0, Number.MAX_SAFE_INTEGER) === 3, CODE.INPUT, label + ' requires exactly three components');
  return clipArray(check, input, 3, 3).map(n => clipNumber(check, n, minimum, maximum, label)) as [number, number, number];
}
function quaternion(input: unknown): Quat {
  check(clipArrayLength(check, input, 0, Number.MAX_SAFE_INTEGER) === 4, CODE.INPUT, 'Local quaternion requires exactly four components');
  const value = clipArray(check, input, 4, 4).map(n => clipNumber(check, n, -1, 1, 'Local quaternion component')) as Quat;
  check(Math.abs(Math.hypot(...value) - 1) <= 1e-9, CODE.RANGE,
    'Local XYZW quaternion must be unit length within 1e-9'); return value;
}
function normalize(value: Quat): Quat {
  const length = Math.hypot(...value);
  check(Number.isFinite(length) && length > 0, CODE.RANGE, 'Derived quaternion length must be finite and positive');
  const result = value.map(n => clipNumber(check, n / length, -1, 1, 'Derived quaternion component')) as Quat;
  check(Math.abs(Math.hypot(...result) - 1) <= 1e-9, CODE.RANGE,
    'Derived quaternion must be unit length within 1e-9'); return result;
}
type LocalTransform = Pick<EngineTransformKeyV0, 'translation' | 'rotationXYZW' | 'scale'>;
function literal(key: EngineTransformKeyV0): LocalTransform {
  return { translation: [...key.translation], rotationXYZW: [...key.rotationXYZW], scale: [...key.scale] };
}
function sample(track: EngineTransformTrackV0, time: number): LocalTransform {
  const keys = track.keys, first = keys[0], last = keys[keys.length - 1];
  // Exact keys precede arithmetic and retain original coefficients and sign bits.
  if (time <= first.time) return literal(first);
  if (time >= last.time) return literal(last);
  for (let i = 1; i < keys.length; i++) {
    const rightKey = keys[i];
    if (time === rightKey.time) return literal(rightKey);
    if (time < rightKey.time) {
      const leftKey = keys[i - 1], alpha = (time - leftKey.time) / (rightKey.time - leftKey.time);
      check(Number.isFinite(alpha) && alpha >= 0 && alpha <= 1, CODE.RANGE, 'Derived segment ratio is invalid');
      const translation = leftKey.translation.map((n, index) => clipNumber(check, n + (rightKey.translation[index] - n) * alpha,
        -1000, 1000, 'Derived local translation')) as [number, number, number];
      const scale = leftKey.scale.map((n, index) => clipNumber(check, n + (rightKey.scale[index] - n) * alpha,
        .01, 100, 'Derived local scale')) as [number, number, number];
      const left = normalize(leftKey.rotationXYZW), right = normalize(rightKey.rotationXYZW);
      const dot = left.reduce((sum, n, index) => sum + n * right[index], 0);
      check(Number.isFinite(dot), CODE.RANGE, 'Derived quaternion dot product is nonfinite');
      // Match the single-channel provider: dot zero retains the authored right sign.
      const sign = dot < 0 ? -1 : 1;
      const rotationXYZW = normalize(left.map((n, index) => n + (sign * right[index] - n) * alpha) as Quat);
      return { translation, rotationXYZW, scale };
    }
  }
  throw new EngineTransformClipError(CODE.RANGE, 'No admitted segment contains request time');
}
function scene(input: unknown, code: 'SCENE' | 'FRAME'): PreparedEngineScene {
  try { return prepareEngineScene(input); }
  catch (cause) { throw new EngineTransformClipError(code, 'Actual complete ' + code.toLowerCase() + ' admission refused', cause); }
}
/** Sample one caller time without modifying original assets or owning a clock. */
export function sampleEngineTransformClip(sceneInput: unknown, clipInput: unknown,
  requestInput: unknown): SampledEngineTransformClip {
  try {
    const originalRequest = request(requestInput), originalClip = clip(clipInput);
    const originalScene = scene(sceneInput, CODE.SCENE).scene;
    check(originalClip.sceneId === originalScene.id, CODE.REFERENCE, 'Clip sceneId must name the complete original scene');
    const nodeIds = new Set(originalScene.nodes.map(node => node.id)), seen = new Set<string>();
    for (const track of originalClip.tracks) {
      check(nodeIds.has(track.nodeId) && !seen.has(track.nodeId), CODE.REFERENCE,
        'Tracks require unique current group or mesh IDs');
      seen.add(track.nodeId);
    }
    const transforms = new Map(originalClip.tracks.map(track => [track.nodeId, sample(track, originalRequest.time)]));
    const candidate = { ...originalScene, nodes: originalScene.nodes.map(node => ({ ...node,
      ...(transforms.get(node.id) ?? {}) })) };
    const sampledScene = scene(candidate, CODE.FRAME);
    return Object.freeze({ originalScene, clip: originalClip, request: originalRequest, scene: sampledScene });
  } catch (cause) {
    if (cause instanceof EngineTransformClipError) throw cause;
    throw new EngineTransformClipError(CODE.INPUT, 'Own source reflection refused', cause);
  }
}
