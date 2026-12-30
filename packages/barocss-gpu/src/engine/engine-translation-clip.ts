import { clipArray, clipArrayLength, clipIdentifier, clipNumber } from './engine-clip-validation-internal.js';
import { BarocssError } from '../core/barocss-error.js';
import { ownRecord } from '../mesh/gpu-data.js';
import { prepareEngineScene } from './engine-scene.js';
import type { EngineSceneV0 } from './engine-scene.js';
import type { Vec3 } from '../core/geometry-types.js';

export const EngineTranslationClipDiagnosticCode = Object.freeze({
  INPUT: 'INPUT', VERSION: 'VERSION', BUDGET: 'BUDGET', REFERENCE: 'REFERENCE',
  RANGE: 'RANGE', SCENE: 'SCENE', FRAME: 'FRAME',
} as const);
export type EngineTranslationClipDiagnosticCode = typeof EngineTranslationClipDiagnosticCode[keyof typeof EngineTranslationClipDiagnosticCode];
export class EngineTranslationClipError extends BarocssError {
  constructor(readonly code: EngineTranslationClipDiagnosticCode, detail: string, cause?: unknown) {
    super(code, 'Engine translation clip: ' + detail, cause === undefined ? { maxLength: 1024 } : { cause, maxLength: 1024 });
    this.name = 'EngineTranslationClipError';
  }
}
export interface EngineTranslationKeyV0 { time: number; translation: Vec3 }
export interface EngineTranslationTrackV0 { nodeId: string; keys: EngineTranslationKeyV0[] }
export interface EngineTranslationClipV0 {
  format: 'barocss-gpu-engine-translation-clip'; version: 0; id: string; sceneId: string;
  coordinateSystem: 'right-handed-y-up'; positionUnit: 'scene'; timeUnit: 'seconds';
  interpolation: 'linear'; tracks: EngineTranslationTrackV0[];
}
export interface EngineTranslationClipRequestV0 {
  format: 'barocss-gpu-engine-translation-clip-request'; version: 0; time: number;
}
export interface SampledEngineTranslationClip {
  readonly originalScene: EngineSceneV0;
  readonly clip: EngineTranslationClipV0;
  readonly request: EngineTranslationClipRequestV0;
  /** Derived complete scene0; the original source and keys remain separate. */
  readonly scene: EngineSceneV0;
}
const CODE = EngineTranslationClipDiagnosticCode;
function check(value: unknown, code: EngineTranslationClipDiagnosticCode, detail: string): asserts value {
  if (!value) throw new EngineTranslationClipError(code, detail);
}
function request(input: unknown): EngineTranslationClipRequestV0 {
  const data = ownRecord(input, ['format', 'version', 'time']);
  check(data.format === 'barocss-gpu-engine-translation-clip-request' && data.version === 0,
    CODE.VERSION, 'Only translation clip request0 is supported');
  return Object.freeze({ format: 'barocss-gpu-engine-translation-clip-request', version: 0,
    time: clipNumber(check, data.time, 0, 3600, 'Request time') });
}
function clip(input: unknown): EngineTranslationClipV0 {
  const data = ownRecord(input, ['format', 'version', 'id', 'sceneId', 'coordinateSystem',
    'positionUnit', 'timeUnit', 'interpolation', 'tracks']);
  check(data.format === 'barocss-gpu-engine-translation-clip' && data.version === 0
    && data.coordinateSystem === 'right-handed-y-up' && data.positionUnit === 'scene'
    && data.timeUnit === 'seconds' && data.interpolation === 'linear', CODE.VERSION,
  'Only clip0, right-handed-y-up/scene/seconds and linear local translations are supported');
  const id = clipIdentifier(check, data.id), sceneId = clipIdentifier(check, data.sceneId);
  let total = 0;
  const rows = clipArray(check, data.tracks, 0, 32).map(input => {
    const row = ownRecord(input, ['nodeId', 'keys']), nodeId = clipIdentifier(check, row.nodeId);
    total += clipArrayLength(check, row.keys, 1, 32);
    check(total <= 512, CODE.BUDGET, 'Aggregate key count exceeds512');
    return { nodeId, input: row.keys };
  });
  // Every per-track and aggregate length is admitted before copying key values.
  const tracks = rows.map(row => {
    let previous: number | undefined;
    const keys = clipArray(check, row.input, 1, 32).map(input => {
      const data = ownRecord(input, ['time', 'translation']);
      const time = clipNumber(check, data.time, 0, 3600, 'Key time');
      check(previous === undefined || time > previous && time - previous >= 1e-6,
        CODE.RANGE, 'Key times require strict increasing order and separation of at least1e-6 seconds');
      previous = time;
      const translation = clipArray(check, data.translation, 3, 3).map(n => clipNumber(check, n, -1000, 1000, 'Local translation')) as [number, number, number];
      Object.freeze(translation); return Object.freeze({ time, translation });
    });
    Object.freeze(keys); return Object.freeze({ nodeId: row.nodeId, keys });
  });
  Object.freeze(tracks);
  return Object.freeze({ format: 'barocss-gpu-engine-translation-clip', version: 0, id, sceneId,
    coordinateSystem: 'right-handed-y-up', positionUnit: 'scene', timeUnit: 'seconds', interpolation: 'linear', tracks });
}
function sample(track: EngineTranslationTrackV0, time: number): Vec3 {
  const keys = track.keys, first = keys[0], last = keys[keys.length - 1];
  // Literal keys precede arithmetic so exact endpoints retain their Number sign bits.
  if (time <= first.time) return [...first.translation];
  if (time >= last.time) return [...last.translation];
  for (let i = 1; i < keys.length; i++) {
    const right = keys[i];
    if (time === right.time) return [...right.translation];
    if (time < right.time) {
      const left = keys[i - 1], alpha = (time - left.time) / (right.time - left.time);
      check(Number.isFinite(alpha) && alpha >= 0 && alpha <= 1, CODE.RANGE, 'Derived segment ratio is invalid');
      return left.translation.map((n, index) => clipNumber(check, n + (right.translation[index] - n) * alpha,
        -1000, 1000, 'Derived local translation')) as [number, number, number];
    }
  }
  throw new EngineTranslationClipError(CODE.RANGE, 'No admitted segment contains request time');
}
function scene(input: unknown, code: 'SCENE' | 'FRAME'): EngineSceneV0 {
  try { return prepareEngineScene(input).scene; }
  catch (cause) { throw new EngineTranslationClipError(code, 'Actual complete ' + code.toLowerCase() + ' admission refused', cause); }
}
/** Sample one caller time without modifying original assets or owning a clock. */
export function sampleEngineTranslationClip(sceneInput: unknown, clipInput: unknown,
  requestInput: unknown): SampledEngineTranslationClip {
  try {
    const originalRequest = request(requestInput), originalClip = clip(clipInput);
    const originalScene = scene(sceneInput, CODE.SCENE);
    check(originalClip.sceneId === originalScene.id, CODE.REFERENCE, 'Clip sceneId must name the complete original scene');
    const nodeIds = new Set(originalScene.nodes.map(node => node.id)), seen = new Set<string>();
    for (const track of originalClip.tracks) {
      check(nodeIds.has(track.nodeId) && !seen.has(track.nodeId), CODE.REFERENCE,
        'Tracks require unique current group or mesh IDs');
      seen.add(track.nodeId);
    }
    const translations = new Map(originalClip.tracks.map(track => [track.nodeId, sample(track, originalRequest.time)]));
    const candidate = { ...originalScene, nodes: originalScene.nodes.map(node => ({ ...node,
      translation: translations.get(node.id) ?? node.translation })) };
    const sampledScene = scene(candidate, CODE.FRAME);
    return Object.freeze({ originalScene, clip: originalClip, request: originalRequest, scene: sampledScene });
  } catch (cause) {
    if (cause instanceof EngineTranslationClipError) throw cause;
    throw new EngineTranslationClipError(CODE.INPUT, 'Own source reflection refused', cause);
  }
}
