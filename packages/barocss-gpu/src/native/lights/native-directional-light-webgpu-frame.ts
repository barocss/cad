import { BarocssError } from '../../core/barocss-error.js';
import type { PrimitiveSceneCpuFrameV0 } from '../../mesh/primitive-frame-preflight.js';
import type { NativeDirectionalLightsV0 } from './native-directional-lights.js';
import type { MeshCamera } from '../../mesh/camera.js';
import type { RGB, Vec3 } from '../../core/geometry-types.js';

export const NativeDirectionalLightWebGPUDiagnosticCode = Object.freeze({
  INPUT: 'INPUT', PROFILE: 'PROFILE', FRAME: 'FRAME', PROGRAM: 'PROGRAM', REPRESENTATION: 'REPRESENTATION',
  BUDGET: 'BUDGET', UNSUPPORTED: 'UNSUPPORTED', INIT: 'INIT', DEVICE_LOST: 'DEVICE_LOST',
  RENDER: 'RENDER', STATE: 'STATE', BUSY: 'BUSY',
} as const);
export type NativeDirectionalLightWebGPUDiagnosticCode =
  typeof NativeDirectionalLightWebGPUDiagnosticCode[keyof typeof NativeDirectionalLightWebGPUDiagnosticCode];

export class NativeDirectionalLightWebGPUError extends BarocssError {
  constructor(readonly code: NativeDirectionalLightWebGPUDiagnosticCode, message: string, ...cause: [] | [unknown]) {
    super(code, message, cause.length ? { cause: cause[0], maxLength: 1024 } : { maxLength: 1024 });
    this.name = 'NativeDirectionalLightWebGPUError';
  }
}

export interface NativeDirectionalLightWebGPUFrameOptions {
  mmToSceneUnit: number;
  translate: Vec3;
  background: RGB;
  camera: MeshCamera;
}

export interface NativeDirectionalLightWebGPURequest {
  format: 'barocss-gpu-native-directional-light-webgpu-request';
  version: 0;
  frame: Omit<PrimitiveSceneCpuFrameV0, 'options'> & { options: NativeDirectionalLightWebGPUFrameOptions };
  lights: NativeDirectionalLightsV0;
}
