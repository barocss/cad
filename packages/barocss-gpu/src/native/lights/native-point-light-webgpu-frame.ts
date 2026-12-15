import { BarocssError } from '../../core/barocss-error.js';
import type { PrimitiveSceneCpuFrameV0 } from '../../mesh/primitive-frame-preflight.js';
import type { NativePointLightsV0 } from './native-point-lights.js';
import type { MeshCamera } from '../../mesh/camera.js';
import type { RGB, Vec3 } from '../../core/geometry-types.js';

export const NativePointLightWebGPUDiagnosticCode = Object.freeze({
  INPUT: 'INPUT', PROFILE: 'PROFILE', FRAME: 'FRAME', PROGRAM: 'PROGRAM', REPRESENTATION: 'REPRESENTATION',
  BUDGET: 'BUDGET', UNSUPPORTED: 'UNSUPPORTED', INIT: 'INIT', DEVICE_LOST: 'DEVICE_LOST',
  RENDER: 'RENDER', STATE: 'STATE', BUSY: 'BUSY',
} as const);
export type NativePointLightWebGPUDiagnosticCode =
  typeof NativePointLightWebGPUDiagnosticCode[keyof typeof NativePointLightWebGPUDiagnosticCode];

export class NativePointLightWebGPUError extends BarocssError {
  constructor(readonly code: NativePointLightWebGPUDiagnosticCode, message: string, ...cause: [] | [unknown]) {
    super(code, message, cause.length ? { cause: cause[0], maxLength: 1024 } : { maxLength: 1024 });
    this.name = 'NativePointLightWebGPUError';
  }
}

export interface NativePointLightWebGPUFrameOptions {
  mmToSceneUnit: number;
  translate: Vec3;
  background: RGB;
  camera: MeshCamera;
}

export interface NativePointLightWebGPURequest {
  format: 'barocss-gpu-native-point-light-webgpu-request';
  version: 0;
  frame: Omit<PrimitiveSceneCpuFrameV0, 'options'> & { options: NativePointLightWebGPUFrameOptions };
  lights: NativePointLightsV0;
}
