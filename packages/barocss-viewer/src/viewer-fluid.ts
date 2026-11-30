import type { ParticleLayerV0 } from '@barocss/gpu';
import { check } from './viewer-math.js';
import { FLUID_TAG, ownRecord } from './viewer-parse.js';
import type { ViewerFluidFrameV0 } from './viewer-types.js';

export function prepareViewerFluidFrame(
  input: ViewerFluidFrameV0,
  mmToSceneUnit: number,
  prior: ViewerFluidFrameV0 | null,
): { frame: ViewerFluidFrameV0; layer: ParticleLayerV0 } {
  const data = ownRecord(input,
    ['version', 'contextId', 'sceneRevision', 'stepIndex', 'particleCount', 'positionsM'], 'Fluid frame');
  check(data.version === 0 && data.particleCount === 256, 'Fluid frame requires version 0 and 256 particles');
  check(typeof data.contextId === 'string' && FLUID_TAG.test(data.contextId)
    && typeof data.sceneRevision === 'string' && FLUID_TAG.test(data.sceneRevision),
  'Fluid frame requires bounded context and revision tags');
  check(typeof data.stepIndex === 'number' && Number.isInteger(data.stepIndex)
    && data.stepIndex >= 0 && data.stepIndex <= 2147483647, 'Fluid step is out of range');
  check(data.positionsM instanceof Float64Array && Object.getPrototypeOf(data.positionsM) === Float64Array.prototype
    && data.positionsM.buffer instanceof ArrayBuffer && data.positionsM.length === 768,
  'Fluid frame requires 256 copied Float64 XYZ metre positions');
  const positionsM = new Float64Array(768), positions: number[] = [];
  for (let i = 0; i < 768; i++) {
    const metre = data.positionsM[i];
    check(Number.isFinite(metre), 'Fluid metre position must be finite');
    positionsM[i] = metre;
    const scene = metre * 1000 * mmToSceneUnit;
    check(Number.isFinite(scene) && Math.abs(scene) <= 1000,
      'Fluid scene position exceeds GPU bounds');
    positions.push(scene);
  }
  if (prior) {
    check(data.contextId === prior.contextId && data.sceneRevision === prior.sceneRevision,
      'Fluid context or revision requires explicit clear or scene replacement');
    check(data.stepIndex >= prior.stepIndex, 'Fluid step regressed');
    if (data.stepIndex === prior.stepIndex) check(positionsM.every((value, index) =>
      Object.is(value, prior.positionsM[index])), 'Equal fluid step changed metre positions');
  }
  const layer: ParticleLayerV0 = {
    version: 0,
    contextId: data.contextId,
    sceneRevision: data.sceneRevision,
    stepIndex: data.stepIndex,
    coordinateSystem: 'right-handed-y-up-scene-units',
    positions,
  };
  const frame: ViewerFluidFrameV0 = {
    version: 0,
    contextId: data.contextId,
    sceneRevision: data.sceneRevision,
    stepIndex: data.stepIndex,
    particleCount: 256,
    positionsM,
  };
  return { frame, layer };
}
