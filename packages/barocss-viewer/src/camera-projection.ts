// Shared internal perspective & orthographic camera ray/projection helpers (#4043).
// Used consistently by viewer-picking, viewer-native-measurement, review-plugin, and fallback-presenter.
import type { MeshCamera } from '@barocss/gpu';
import { add, check, cross, dot, multiply, subtract, unit } from './viewer-math.js';
import type { ReadVec3, Vec3 } from './viewer-types.js';

export interface ProjectionMeshCamera extends MeshCamera {
  readonly projection?: 'perspective' | 'orthographic';
  /** Full world height (in scene units) visible at target depth for orthographic projection. */
  readonly orthoHeight?: number;
}

export interface CameraProjectionBasis {
  readonly isOrthographic: boolean;
  readonly eye: Vec3;
  readonly forward: Vec3;
  readonly backward: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly focusDistance: number;
  readonly aspect: number;
  readonly tangent: number;
  readonly halfWidth: number;
  readonly halfHeight: number;
}

export interface CameraPickRay {
  readonly origin: Vec3;
  readonly direction: Vec3;
}

export interface SceneNdcProjection {
  readonly vx: number;
  readonly vy: number;
  readonly depth: number;
  readonly ndcX: number;
  readonly ndcY: number;
}

/**
 * Resolve orthographic half-height (in scene units) using explicit `orthoHeight` when finite and positive,
 * otherwise matching the perspective frustum height at `focusDistance` (`focusDistance * tan(fovY / 2)`).
 */
export function resolveOrthoHalfHeight(
  fovYDeg: number,
  focusDistance: number,
  orthoHeight?: number,
): number {
  if (orthoHeight !== undefined && Number.isFinite(orthoHeight) && orthoHeight > 0) {
    return orthoHeight / 2;
  }
  const safeFov = Number.isFinite(fovYDeg) ? Math.max(1e-3, Math.min(179.999, fovYDeg)) : 45;
  const safeDist = Number.isFinite(focusDistance) && focusDistance > 0 ? focusDistance : 1;
  return safeDist * Math.tan((safeFov * Math.PI) / 360);
}

/**
 * Build a validated right-handed camera basis and frustum scale supporting both
 * perspective and orthographic (`camera.projection === 'orthographic'`) projections.
 */
export function resolveCameraProjectionBasis(
  camera: ProjectionMeshCamera,
  aspect: number,
): CameraProjectionBasis {
  check(
    Number.isFinite(camera.fovY) && camera.fovY > 0 && camera.fovY < 180,
    'Camera FOV must be finite in (0, 180)',
  );
  const rawOffset = subtract(camera.eye, camera.target);
  const focusDistance = Math.hypot(...rawOffset);
  check(Number.isFinite(focusDistance) && focusDistance > 0, 'Camera eye and target must be distinct');
  const backward = unit(rawOffset);
  const forward = multiply(backward, -1);
  const right = unit(cross(camera.up, backward));
  const up = cross(backward, right);
  const tangent = Math.tan((camera.fovY * Math.PI) / 360);
  check(
    Number.isFinite(tangent) && tangent > 0 && Number.isFinite(aspect) && aspect > 0,
    'Camera projection frustum scale must be finite and positive',
  );
  const isOrthographic = camera.projection === 'orthographic';
  const halfHeight = isOrthographic
    ? resolveOrthoHalfHeight(camera.fovY, focusDistance, camera.orthoHeight)
    : tangent;
  const halfWidth = halfHeight * aspect;
  check(
    Number.isFinite(halfHeight) && halfHeight > 0 && Number.isFinite(halfWidth) && halfWidth > 0,
    'Camera projection half-extents must be finite and positive',
  );
  return {
    isOrthographic,
    eye: [camera.eye[0], camera.eye[1], camera.eye[2]],
    forward,
    backward,
    right,
    up,
    focusDistance,
    aspect,
    tangent,
    halfWidth,
    halfHeight,
  };
}

/**
 * Construct a world/scene-space pick ray for CSS viewport coordinates `(xCss, yCss)`.
 * - Perspective: ray originates at `camera.eye` through the frustum pixel direction.
 * - Orthographic: parallel ray along `forward` originating at `eye + right*(ndcX*halfW) + up*(ndcY*halfH)`.
 */
export function createCameraPickRay(
  basis: CameraProjectionBasis,
  xCss: number,
  yCss: number,
  cssWidth: number,
  cssHeight: number,
): CameraPickRay {
  const ndcX = (2 * xCss) / cssWidth - 1;
  const ndcY = 1 - (2 * yCss) / cssHeight;
  if (basis.isOrthographic) {
    const origin = add(
      basis.eye,
      add(multiply(basis.right, ndcX * basis.halfWidth), multiply(basis.up, ndcY * basis.halfHeight)),
    );
    return { origin, direction: basis.forward };
  }
  const direction = unit(
    add(
      basis.forward,
      add(multiply(basis.right, ndcX * basis.halfWidth), multiply(basis.up, ndcY * basis.halfHeight)),
    ),
  );
  return { origin: basis.eye, direction };
}

/**
 * Project a scene-space 3D point into camera view coordinates `(vx, vy, depth)` and NDC `(ndcX, ndcY)`.
 */
export function projectScenePointToNdc(
  basis: CameraProjectionBasis,
  positionScene: ReadVec3,
): SceneNdcProjection {
  const offset = subtract(positionScene, basis.eye);
  const vx = dot(offset, basis.right);
  const vy = dot(offset, basis.up);
  const depth = dot(offset, basis.forward);
  if (basis.isOrthographic) {
    return {
      vx,
      vy,
      depth,
      ndcX: vx / basis.halfWidth,
      ndcY: vy / basis.halfHeight,
    };
  }
  return {
    vx,
    vy,
    depth,
    ndcX: vx / (depth * basis.halfWidth),
    ndcY: vy / (depth * basis.halfHeight),
  };
}

/**
 * Signed distances from a camera-space point `[vx, vy, depth]` to the 6 frustum clipping planes
 * (`near, far, left, right, bottom, top`; >= 0 means inside).
 */
export function cameraFrustumPlaneDistances(
  basis: CameraProjectionBasis,
  camera: Pick<MeshCamera, 'near' | 'far'>,
  positionView: ReadVec3,
): [number, number, number, number, number, number] {
  const [vx, vy, z] = positionView;
  if (basis.isOrthographic) {
    return [
      z - camera.near,
      camera.far - z,
      vx + basis.halfWidth,
      basis.halfWidth - vx,
      vy + basis.halfHeight,
      basis.halfHeight - vy,
    ];
  }
  return [
    z - camera.near,
    camera.far - z,
    vx + z * basis.halfWidth,
    z * basis.halfWidth - vx,
    vy + z * basis.halfHeight,
    z * basis.halfHeight - vy,
  ];
}
