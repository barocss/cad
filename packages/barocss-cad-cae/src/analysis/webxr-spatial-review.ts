// #1577: WebXR Spatial CAD Design Review — 1:1 Scale Transform, Dual-Hand Section Plane & Spatial Measurement

import type { Vec3 } from '@barocss/cad';

export type XrVec3 = Vec3;

export interface XrHandPose {
  readonly positionM: XrVec3;
  readonly forwardDir: XrVec3;
  readonly pinchStrength: number;
}

export interface XrSectionPlane {
  readonly originMM: XrVec3;
  readonly normal: XrVec3;
  readonly offsetMM: number;
}

export interface XrSpatialMeasurement {
  readonly pointAMM: XrVec3;
  readonly pointBMM: XrVec3;
  readonly distanceMM: number;
  readonly deltaMM: XrVec3;
}

/**
 * Converts a WebXR real-world pose in meters into 1:1 CAD model coordinates in millimeters.
 */
export function xrMetersToCadMM(posM: XrVec3, scaleFactor = 1.0): XrVec3 {
  if (!(Number.isFinite(scaleFactor) && scaleFactor > 0)) {
    throw new RangeError('scaleFactor must be a finite positive number');
  }
  if (!Number.isFinite(posM[0]) || !Number.isFinite(posM[1]) || !Number.isFinite(posM[2])) {
    throw new RangeError('posM coordinates must be finite numbers');
  }
  const s = 1000 / scaleFactor;
  return [posM[0] * s, posM[1] * s, posM[2] * s];
}

/**
 * Computes a live interactive section-cut plane controlled by two-handed XR controller poses.
 */
export function computeDualHandSectionPlane(left: XrHandPose, right: XrHandPose, scaleFactor = 1.0): XrSectionPlane {
  const a = xrMetersToCadMM(left.positionM, scaleFactor);
  const b = xrMetersToCadMM(right.positionM, scaleFactor);
  const originMM: XrVec3 = [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]), 0.5 * (a[2] + b[2])];
  const span: XrVec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const fwd: XrVec3 = [
    0.5 * (left.forwardDir[0] + right.forwardDir[0]),
    0.5 * (left.forwardDir[1] + right.forwardDir[1]),
    0.5 * (left.forwardDir[2] + right.forwardDir[2]),
  ];
  // Cross product span x fwd gives plane normal orthogonal to the two-hand bar and gaze
  let nx = span[1] * fwd[2] - span[2] * fwd[1];
  let ny = span[2] * fwd[0] - span[0] * fwd[2];
  let nz = span[0] * fwd[1] - span[1] * fwd[0];
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen < 1e-6) { nx = 0; ny = 0; nz = 1; }
  else { nx /= nLen; ny /= nLen; nz /= nLen; }
  const offsetMM = originMM[0] * nx + originMM[1] * ny + originMM[2] * nz;
  return { originMM, normal: [nx, ny, nz], offsetMM };
}

/**
 * Measures 1:1 Euclidean distance in millimeters between two pinched XR hand positions.
 */
export function measureXrSpatialDistance(left: XrHandPose, right: XrHandPose, scaleFactor = 1.0): XrSpatialMeasurement {
  const pointAMM = xrMetersToCadMM(left.positionM, scaleFactor);
  const pointBMM = xrMetersToCadMM(right.positionM, scaleFactor);
  const dx = pointBMM[0] - pointAMM[0];
  const dy = pointBMM[1] - pointAMM[1];
  const dz = pointBMM[2] - pointAMM[2];
  return {
    pointAMM,
    pointBMM,
    distanceMM: Math.round(Math.hypot(dx, dy, dz) * 1e3) / 1e3,
    deltaMM: [Math.round(dx * 1e3) / 1e3, Math.round(dy * 1e3) / 1e3, Math.round(dz * 1e3) / 1e3],
  };
}
